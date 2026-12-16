import Foundation

#if os(macOS)
import Virtualization
import Darwin

/// Manages the lifecycle of a single Navis 4-disk Linux Micro-VM on macOS using
/// Apple's `Virtualization.framework` (`VZVirtualMachine`), mirroring `@ant/claude-swift`.
///
/// Virtual hardware layout:
/// - `VZLinuxBootLoader`: direct `vmlinux` + `initrd-micro`
/// - 3x `VZVirtioBlockDeviceConfiguration`: `rootfs` (ro), `navis-bin` (ro), `sessiondata` (rw)
/// - `VZVirtioFileSystemDeviceConfiguration`: VirtioFS `VZMultipleDirectoryShare` for host folders
/// - `VZVirtioSocketDeviceConfiguration`: vsock bridge to `navis-guestd` (port 49152) and
///   `gvisor-tap-vsock` host networking (port 49153)
final class VMController: NSObject, VZVirtualMachineDelegate, VZVirtioSocketListenerDelegate {
    typealias EventCallback = (RPCMessage) -> Void

    private static let blockedSystemPrefixes: [String] = [
        "/System",
        "/Library",
        "/usr",
        "/bin",
        "/sbin",
        "/private/etc",
        "/private/var",
        "/etc",
        "/var",
        "/dev",
        "/cores",
    ]

    private let vmQueue = DispatchQueue(label: "com.navis.vm.vz", qos: .userInitiated)
    private let stateLock = NSLock()
    private let vsockWriteLock = NSLock()

    private var currentConfig: VMConfigureParams?
    private var virtualMachine: VZVirtualMachine?
    private var directoryShare: VZMultipleDirectoryShare?
    private var sharedDirectories: [String: VZSharedDirectory] = [:]
    private var mountModes: [String: String] = [:]

    // Strong references to active vsock objects (Virtualization.framework closes the fd on dealloc)
    private var guestConnection: VZVirtioSocketConnection?
    private var networkListener: VZVirtioSocketListener?
    private var networkConnections: [VZVirtioSocketConnection] = []

    // Request/response correlation for RPCs forwarded to navis-guestd over vsock
    private var nextGuestRequestId: Int64 = 1
    private var pendingGuestCalls: [Int64: (DispatchSemaphore, Result<RPCMessage, Error>?)] = [:]

    // Serial console handles kept alive for the VM lifetime
    private var consoleReadPipe: Pipe?
    private var consoleWriteHandle: FileHandle?

    private let eventCallback: EventCallback

    init(eventCallback: @escaping EventCallback) {
        self.eventCallback = eventCallback
        super.init()
    }

    // MARK: - Host / VM Lifecycle RPCs

    func configure(_ params: VMConfigureParams) throws -> JSONValue {
        let requiredFiles = [
            ("vmlinuxPath", params.vmlinuxPath),
            ("initrdPath", params.initrdPath),
            ("rootfsPath", params.rootfsPath),
            ("navisBinPath", params.navisBinPath),
            ("sessionDataPath", params.sessionDataPath),
        ]
        for (field, filePath) in requiredFiles {
            guard FileManager.default.fileExists(atPath: filePath) else {
                throw VMProtoError.rpcError(
                    code: RPCErrorCode.invalidParams,
                    message: "missing \(field): \(filePath)"
                )
            }
        }

        let tag = params.sharedTag ?? VMProtoConstants.defaultSharedTag
        try VZVirtioFileSystemDeviceConfiguration.validateTag(tag)

        if let existingState = currentVMState(), existingState == .running || existingState == .starting {
            throw VMProtoError.rpcError(
                code: RPCErrorCode.invalidRequest,
                message: "cannot reconfigure while VM is running; call stopVM first"
            )
        }

        stateLock.lock()
        self.currentConfig = params
        stateLock.unlock()

        return .object([
            "configured": .bool(true),
            "cpuCount": .int(Int64(resolvedCPUCount(params.cpuCount))),
            "memoryMB": .int(Int64(resolvedMemoryBytes(params.memoryMB) / (1024 * 1024))),
            "sharedTag": .string(tag),
            "vsockGuestPort": .int(Int64(params.vsockGuestPort ?? VMProtoConstants.defaultGuestVsockPort)),
            "networkVsockPort": .int(Int64(params.networkVsockPort ?? VMProtoConstants.defaultNetworkVsockPort)),
        ])
    }

    func startVM() throws -> JSONValue {
        stateLock.lock()
        guard let params = currentConfig else {
            stateLock.unlock()
            throw VMProtoError.rpcError(
                code: RPCErrorCode.vmNotConfigured,
                message: "VM is not configured; call configure first"
            )
        }
        stateLock.unlock()

        if currentVMState() == .running {
            return .object(["started": .bool(true), "state": .string("running")])
        }

        let vzConfig = try buildVZConfiguration(from: params)
        let vm = VZVirtualMachine(configuration: vzConfig, queue: vmQueue)
        vm.delegate = self

        let startSem = DispatchSemaphore(value: 0)
        var startError: Error?

        vmQueue.async {
            self.stateLock.lock()
            self.virtualMachine = vm
            self.stateLock.unlock()

            // Attach vsock listener for gvisor-tap-vsock host network bridge before boot
            if let sockDevice = vm.socketDevices.first as? VZVirtioSocketDevice {
                let listener = VZVirtioSocketListener()
                listener.delegate = self
                let netPort = params.networkVsockPort ?? VMProtoConstants.defaultNetworkVsockPort
                sockDevice.setSocketListener(listener, forPort: netPort)
                self.stateLock.lock()
                self.networkListener = listener
                self.stateLock.unlock()
            }

            vm.start { result in
                if case .failure(let err) = result {
                    startError = err
                }
                startSem.signal()
            }
        }

        startSem.wait()
        if let err = startError {
            emitStateChange("error", detail: err.localizedDescription)
            throw VMProtoError.rpcError(
                code: RPCErrorCode.internalError,
                message: "failed to start VM: \(err.localizedDescription)"
            )
        }

        emitStateChange("running", detail: nil)

        // Begin asynchronous vsock handshake with navis-guestd inside the guest
        let guestPort = params.vsockGuestPort ?? VMProtoConstants.defaultGuestVsockPort
        connectGuestWithRetry(vm: vm, port: guestPort, attemptsRemaining: 60)

        return .object([
            "started": .bool(true),
            "state": .string("running"),
        ])
    }

    func stopVM(force: Bool) throws -> JSONValue {
        stateLock.lock()
        guard let vm = virtualMachine else {
            stateLock.unlock()
            return .object(["stopped": .bool(true), "state": .string("stopped")])
        }
        stateLock.unlock()

        let stopSem = DispatchSemaphore(value: 0)
        var stopError: Error?

        vmQueue.async {
            if vm.state == .stopped {
                stopSem.signal()
                return
            }

            if !force && vm.canRequestStop {
                do {
                    try vm.requestStop()
                    stopSem.signal()
                    return
                } catch {
                    // Fall through to hard stop if graceful requestStop fails
                }
            }

            if vm.canStop {
                vm.stop { err in
                    stopError = err
                    stopSem.signal()
                }
            } else {
                stopSem.signal()
            }
        }

        stopSem.wait()
        cleanupGuestConnections()

        if let err = stopError {
            throw VMProtoError.rpcError(
                code: RPCErrorCode.internalError,
                message: "failed to stop VM: \(err.localizedDescription)"
            )
        }

        emitStateChange("stopped", detail: force ? "forced" : "requested")
        return .object(["stopped": .bool(true), "state": .string("stopped")])
    }

    func isRunning() -> JSONValue {
        stateLock.lock()
        let vm = virtualMachine
        stateLock.unlock()

        guard let vm else {
            return .object(["running": .bool(false), "state": .string("stopped")])
        }

        var stateStr = "stopped"
        var running = false
        let sem = DispatchSemaphore(value: 0)
        vmQueue.async {
            switch vm.state {
            case .running:
                running = true
                stateStr = "running"
            case .starting:
                stateStr = "starting"
            case .stopping:
                stateStr = "stopping"
            case .paused, .pausing, .resuming:
                stateStr = "paused"
            case .error:
                stateStr = "error"
            case .stopped:
                stateStr = "stopped"
            default:
                stateStr = "unknown"
            }
            sem.signal()
        }
        sem.wait()

        return .object([
            "running": .bool(running),
            "state": .string(stateStr),
        ])
    }

    func isGuestConnected() -> JSONValue {
        stateLock.lock()
        let connected = (guestConnection != nil)
        stateLock.unlock()
        return .object(["connected": .bool(connected)])
    }

    func getHostMemory() -> JSONValue {
        let totalBytes = ProcessInfo.processInfo.physicalMemory
        return .object([
            "totalBytes": .int(Int64(totalBytes)),
            "totalMB": .int(Int64(totalBytes / (1024 * 1024))),
            "totalMb": .int(Int64(totalBytes / (1024 * 1024))),
        ])
    }

    func diagnostics() -> JSONValue {
        let runningObj = isRunning().objectValue
        let vmState = runningObj?["state"]?.stringValue ?? "stopped"

        stateLock.lock()
        let connected = (guestConnection != nil)
        let activeShares = sharedDirectories.count
        let bundleReady = (currentConfig != nil)
        stateLock.unlock()

        return .object([
            "serviceVersion": .string(VMProtoConstants.daemonVersion),
            "platform": .string("darwin"),
            "vmState": .string(vmState),
            "guestConnected": .bool(connected),
            "activeShares": .int(Int64(activeShares)),
            "bundleReady": .bool(bundleReady),
        ])
    }

    // MARK: - VirtioFS Folder Sharing (`mountPath`)

    func mountPath(_ params: MountPathParams) throws -> JSONValue {
        let mode = params.mode.lowercased()
        guard ["ro", "rw", "rwd", "off"].contains(mode) else {
            throw VMProtoError.rpcError(
                code: RPCErrorCode.invalidParams,
                message: "invalid mount mode '\(params.mode)'; expected ro|rw|rwd|off"
            )
        }

        let shareKey = params.resolvedShareName
        guard !shareKey.isEmpty, !shareKey.contains("/"), !shareKey.contains("\\"), shareKey != ".", shareKey != ".." else {
            throw VMProtoError.rpcError(
                code: RPCErrorCode.invalidParams,
                message: "invalid share name '\(shareKey)'"
            )
        }

        var canonicalHostPath = params.hostPath ?? ""
        if mode == "off" {
            updateDirectoryShare(key: shareKey, directory: nil, mode: "off")
        } else {
            guard let rawHostPath = params.hostPath, !rawHostPath.isEmpty else {
                throw VMProtoError.rpcError(
                    code: RPCErrorCode.invalidParams,
                    message: "hostPath is required when mode is '\(mode)'"
                )
            }
            let resolvedURL = try validateHostSharePath(rawHostPath)
            canonicalHostPath = resolvedURL.path
            // Enforce read-only at hypervisor VirtioFS boundary for "ro";
            // "rw" (write-without-delete) and "rwd" are further enforced by navis-fsguard in guest.
            let sharedDir = VZSharedDirectory(url: resolvedURL, readOnly: mode == "ro")
            updateDirectoryShare(key: shareKey, directory: sharedDir, mode: mode)
        }

        let effectiveGuestPath: String
        if let gp = params.guestPath, !gp.isEmpty {
            effectiveGuestPath = gp
        } else {
            effectiveGuestPath = "/sessions/mnt/\(shareKey)"
        }

        // Notify navis-guestd over vsock if already connected so navis-fsguard applies ro/rw/rwd/hidefs
        if isGuestCurrentlyConnected() {
            var guestObj: [String: JSONValue] = [
                "shareName": .string(shareKey),
                "guestPath": .string(effectiveGuestPath),
                "mode": .string(mode),
            ]
            if let sessionId = params.sessionId, !sessionId.isEmpty {
                guestObj["sessionId"] = .string(sessionId)
            }
            if !canonicalHostPath.isEmpty {
                guestObj["hostPath"] = .string(canonicalHostPath)
            }
            if let globs = params.resolvedHideGlobs, !globs.isEmpty {
                guestObj["hideGlobs"] = .array(globs.map { .string($0) })
            }
            _ = try forwardToGuest(method: "mountPath", params: .object(guestObj), timeoutSec: 15)
        }

        return .object([
            "mounted": .bool(mode != "off"),
            "shareName": .string(shareKey),
            "name": .string(shareKey),
            "hostPath": .string(canonicalHostPath),
            "mode": .string(mode),
            "guestPath": .string(effectiveGuestPath),
        ])
    }

    private func validateHostSharePath(_ rawPath: String) throws -> URL {
        let expanded = (rawPath as NSString).expandingTildeInPath
        let canonicalURL = URL(fileURLWithPath: expanded).resolvingSymlinksInPath().standardizedFileURL
        let canonicalPath = canonicalURL.path

        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: canonicalPath, isDirectory: &isDir), isDir.boolValue else {
            throw VMProtoError.rpcError(
                code: RPCErrorCode.invalidParams,
                message: "hostPath does not exist or is not a directory: \(canonicalPath)"
            )
        }

        if canonicalPath == "/" || canonicalPath == "/Volumes" {
            throw VMProtoError.rpcError(
                code: RPCErrorCode.pathBlocked,
                message: "refusing to mount root path: \(canonicalPath)"
            )
        }

        for prefix in Self.blockedSystemPrefixes {
            if canonicalPath == prefix || canonicalPath.hasPrefix(prefix + "/") {
                throw VMProtoError.rpcError(
                    code: RPCErrorCode.pathBlocked,
                    message: "refusing to mount protected macOS system path: \(canonicalPath)"
                )
            }
        }

        return canonicalURL
    }

    private func updateDirectoryShare(key: String, directory: VZSharedDirectory?, mode: String) {
        let sem = DispatchSemaphore(value: 0)
        vmQueue.async {
            self.stateLock.lock()
            if let directory {
                self.sharedDirectories[key] = directory
                self.mountModes[key] = mode
            } else {
                self.sharedDirectories.removeValue(forKey: key)
                self.mountModes.removeValue(forKey: key)
            }
            let snapshot = self.sharedDirectories
            let share = self.directoryShare
            self.stateLock.unlock()

            share?.directories = snapshot
            sem.signal()
        }
        sem.wait()
    }

    // MARK: - Guest RPC Forwarding over Vsock (`spawn`, `writeStdin`, `kill`, etc.)

    func forwardToGuest(method: String, params: JSONValue?, timeoutSec: TimeInterval = 30) throws -> JSONValue {
        stateLock.lock()
        guard let conn = guestConnection else {
            stateLock.unlock()
            throw VMProtoError.rpcError(
                code: RPCErrorCode.guestNotConnected,
                message: "navis-guestd is not connected over vsock"
            )
        }
        let reqId = nextGuestRequestId
        nextGuestRequestId += 1
        let sem = DispatchSemaphore(value: 0)
        pendingGuestCalls[reqId] = (sem, nil)
        stateLock.unlock()

        let msg = RPCMessage.request(id: .int(reqId), method: method, params: params)
        do {
            let encoded = try JSONEncoder().encode(msg)
            vsockWriteLock.lock()
            defer { vsockWriteLock.unlock() }
            try FrameCodec.writeFrame(encoded, to: conn.fileDescriptor)
        } catch {
            stateLock.lock()
            pendingGuestCalls.removeValue(forKey: reqId)
            stateLock.unlock()
            throw VMProtoError.rpcError(
                code: RPCErrorCode.guestNotConnected,
                message: "failed writing '\(method)' to navis-guestd: \(error)"
            )
        }

        let waitResult = sem.wait(timeout: .now() + timeoutSec)

        stateLock.lock()
        let completed = pendingGuestCalls.removeValue(forKey: reqId)?.1
        stateLock.unlock()

        if waitResult == .timedOut {
            throw VMProtoError.rpcError(
                code: RPCErrorCode.internalError,
                message: "timed out waiting for navis-guestd reply to '\(method)'"
            )
        }

        guard let result = completed else {
            throw VMProtoError.rpcError(
                code: RPCErrorCode.guestNotConnected,
                message: "navis-guestd connection closed during '\(method)'"
            )
        }

        switch result {
        case .failure(let err):
            throw err
        case .success(let reply):
            if let rpcErr = reply.error {
                throw VMProtoError.rpcError(code: rpcErr.code, message: rpcErr.message, data: rpcErr.data)
            }
            return reply.result ?? .object([:])
        }
    }

    // MARK: - VZVirtualMachineConfiguration Assembly

    private func buildVZConfiguration(from params: VMConfigureParams) throws -> VZVirtualMachineConfiguration {
        let config = VZVirtualMachineConfiguration()

        // 1. Direct Linux kernel + initrd-micro bootloader
        let bootLoader = VZLinuxBootLoader(kernelURL: URL(fileURLWithPath: params.vmlinuxPath))
        bootLoader.initialRamdiskURL = URL(fileURLWithPath: params.initrdPath)
        let guestPort = params.vsockGuestPort ?? VMProtoConstants.defaultGuestVsockPort
        let sharedTag = params.sharedTag ?? VMProtoConstants.defaultSharedTag
        bootLoader.commandLine = params.cmdline ??
            "console=hvc0 root=/dev/vda ro navis.vsock_port=\(guestPort) navis.host_fs=virtiofs navis.host_tag=\(sharedTag)"
        config.bootLoader = bootLoader

        // 2. CPU, Memory, Generic Platform & Entropy
        config.cpuCount = resolvedCPUCount(params.cpuCount)
        config.memorySize = resolvedMemoryBytes(params.memoryMB)
        config.platform = VZGenericPlatformConfiguration()
        config.entropyDevices = [VZVirtioEntropyDeviceConfiguration()]

        // 3. Three Virtio Block Disks: rootfs (ro), navis-bin (ro), sessiondata (rw)
        let rootfsAttachment = try VZDiskImageStorageDeviceAttachment(
            url: URL(fileURLWithPath: params.rootfsPath),
            readOnly: true
        )
        let navisBinAttachment = try VZDiskImageStorageDeviceAttachment(
            url: URL(fileURLWithPath: params.navisBinPath),
            readOnly: true
        )
        let sessionDataAttachment = try VZDiskImageStorageDeviceAttachment(
            url: URL(fileURLWithPath: params.sessionDataPath),
            readOnly: false
        )
        config.storageDevices = [
            VZVirtioBlockDeviceConfiguration(attachment: rootfsAttachment),
            VZVirtioBlockDeviceConfiguration(attachment: navisBinAttachment),
            VZVirtioBlockDeviceConfiguration(attachment: sessionDataAttachment),
        ]

        // 4. VirtioFS Directory Sharing (dynamic VZMultipleDirectoryShare)
        let fsDevice = VZVirtioFileSystemDeviceConfiguration(tag: sharedTag)
        stateLock.lock()
        let initialDirs = sharedDirectories
        let multiShare = VZMultipleDirectoryShare(directories: initialDirs)
        self.directoryShare = multiShare
        stateLock.unlock()
        fsDevice.share = multiShare
        config.directorySharingDevices = [fsDevice]

        // 5. Virtio Socket Device (vsock bridge for navis-guestd & gvisor-tap-vsock)
        config.socketDevices = [VZVirtioSocketDeviceConfiguration()]

        // 6. Virtio Console Serial Port (kernel/init diagnostics)
        let serialPort = VZVirtioConsoleDeviceSerialPortConfiguration()
        let readPipe = Pipe()
        let writeHandle: FileHandle
        if let logPath = params.consoleLogPath, !logPath.isEmpty {
            FileManager.default.createFile(atPath: logPath, contents: nil)
            writeHandle = try FileHandle(forWritingTo: URL(fileURLWithPath: logPath))
        } else {
            writeHandle = FileHandle.nullDevice
        }
        self.consoleReadPipe = readPipe
        self.consoleWriteHandle = writeHandle
        serialPort.attachment = VZFileHandleSerialPortAttachment(
            fileHandleForReading: readPipe.fileHandleForReading,
            fileHandleForWriting: writeHandle
        )
        config.serialPorts = [serialPort]

        try config.validate()
        return config
    }

    private func resolvedCPUCount(_ requested: Int?) -> Int {
        let hostCPUs = ProcessInfo.processInfo.processorCount
        let desired = requested ?? max(2, min(4, hostCPUs / 2))
        let minAllowed = VZVirtualMachineConfiguration.minimumAllowedCPUCount
        let maxAllowed = VZVirtualMachineConfiguration.maximumAllowedCPUCount
        return max(minAllowed, min(desired, maxAllowed))
    }

    private func resolvedMemoryBytes(_ requestedMB: Int?) -> UInt64 {
        let desiredBytes = UInt64(requestedMB ?? 2048) * 1024 * 1024
        let minAllowed = VZVirtualMachineConfiguration.minimumAllowedMemorySize
        let maxAllowed = VZVirtualMachineConfiguration.maximumAllowedMemorySize
        return max(minAllowed, min(desiredBytes, maxAllowed))
    }

    // MARK: - Vsock Guest Connection & Event Pump

    private func connectGuestWithRetry(vm: VZVirtualMachine, port: UInt32, attemptsRemaining: Int) {
        guard attemptsRemaining > 0 else {
            logStderr("warn: exhausted vsock connection retries to navis-guestd on port \(port)")
            return
        }

        vmQueue.asyncAfter(deadline: .now() + 0.5) { [weak self] in
            guard let self, vm.state == .running else { return }
            guard let sockDevice = vm.socketDevices.first as? VZVirtioSocketDevice else { return }

            sockDevice.connect(toPort: port) { result in
                switch result {
                case .success(let connection):
                    self.stateLock.lock()
                    self.guestConnection = connection
                    self.stateLock.unlock()

                    self.logStderr("info: connected to navis-guestd over vsock port \(port)")
                    self.emitStateChange("guest_connected", detail: "vsock:\(port)")
                    self.startGuestReaderLoop(connection: connection)
                    self.syncInitialTime()

                case .failure:
                    self.connectGuestWithRetry(vm: vm, port: port, attemptsRemaining: attemptsRemaining - 1)
                }
            }
        }
    }

    private func syncInitialTime() {
        var ts = timespec()
        clock_gettime(CLOCK_REALTIME, &ts)
        let nowNano = Int64(ts.tv_sec) * 1_000_000_000 + Int64(ts.tv_nsec)
        DispatchQueue.global(qos: .utility).async { [weak self] in
            _ = try? self?.forwardToGuest(
                method: "syncTime",
                params: .object(["unixNano": .int(nowNano)]),
                timeoutSec: 5
            )
        }
    }

    private func startGuestReaderLoop(connection: VZVirtioSocketConnection) {
        let fd = connection.fileDescriptor
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self else { return }
            let decoder = JSONDecoder()

            while true {
                do {
                    guard let frame = try FrameCodec.readFrame(from: fd) else {
                        break // clean EOF
                    }
                    let msg = try decoder.decode(RPCMessage.self, from: frame)
                    if let idVal = msg.id, let reqId = idVal.intValue {
                        self.completeGuestCall(reqId: Int64(reqId), result: .success(msg))
                    } else if msg.method != nil {
                        // Event notification from guest (stdout, stderr, exit, fs_delete_blocked)
                        self.eventCallback(msg)
                    }
                } catch {
                    self.logStderr("warn: vsock guest reader terminated: \(error)")
                    break
                }
            }

            self.cleanupGuestConnections()
            self.emitStateChange("guest_disconnected", detail: nil)
        }
    }

    private func completeGuestCall(reqId: Int64, result: Result<RPCMessage, Error>) {
        stateLock.lock()
        if let entry = pendingGuestCalls[reqId] {
            pendingGuestCalls[reqId] = (entry.0, result)
            stateLock.unlock()
            entry.0.signal()
        } else {
            stateLock.unlock()
        }
    }

    private func cleanupGuestConnections() {
        stateLock.lock()
        guestConnection = nil
        networkConnections.removeAll()
        let pending = pendingGuestCalls
        pendingGuestCalls.removeAll()
        stateLock.unlock()

        for (_, (sem, _)) in pending {
            sem.signal()
        }
    }

    private func currentVMState() -> VZVirtualMachine.State? {
        stateLock.lock()
        let vm = virtualMachine
        stateLock.unlock()
        guard let vm else { return nil }
        return vmQueue.sync { vm.state }
    }

    private func isGuestCurrentlyConnected() -> Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return guestConnection != nil
    }

    private func emitStateChange(_ state: String, detail: String?) {
        var payload: [String: JSONValue] = ["state": .string(state)]
        if let detail {
            payload["detail"] = .string(detail)
        }
        eventCallback(RPCMessage.notification(method: "vm_state_changed", params: .object(payload)))
    }

    private func logStderr(_ msg: String) {
        FileHandle.standardError.write(Data("[navis-vm-darwin] \(msg)\n".utf8))
    }

    // MARK: - VZVirtualMachineDelegate

    func guestDidStop(_ virtualMachine: VZVirtualMachine) {
        cleanupGuestConnections()
        emitStateChange("stopped", detail: "guest_exited")
    }

    func virtualMachine(_ virtualMachine: VZVirtualMachine, didStopWithError error: Error) {
        cleanupGuestConnections()
        emitStateChange("error", detail: error.localizedDescription)
    }

    // MARK: - VZVirtioSocketListenerDelegate (`gvisor-tap-vsock` Bridge)

    func listener(
        _ listener: VZVirtioSocketListener,
        shouldAcceptNewConnection connection: VZVirtioSocketConnection,
        from socketDevice: VZVirtioSocketDevice
    ) -> Bool {
        stateLock.lock()
        networkConnections.append(connection)
        stateLock.unlock()

        logStderr("info: accepted gvisor-tap-vsock stream on destinationPort=\(connection.destinationPort)")
        return true
    }
}

#else

/// Non-macOS placeholder so source analysis clearly indicates macOS-only `Virtualization.framework`.
final class VMController {
    typealias EventCallback = (RPCMessage) -> Void
    init(eventCallback: @escaping EventCallback) {}
    func configure(_ params: VMConfigureParams) throws -> JSONValue {
        throw VMProtoError.rpcError(code: RPCErrorCode.internalError, message: "navis-vm-darwin requires macOS 13+")
    }
    func startVM() throws -> JSONValue {
        throw VMProtoError.rpcError(code: RPCErrorCode.internalError, message: "navis-vm-darwin requires macOS 13+")
    }
    func stopVM(force: Bool) throws -> JSONValue {
        return .object(["stopped": .bool(true)])
    }
    func isRunning() -> JSONValue {
        return .object(["running": .bool(false), "state": .string("unsupported_platform")])
    }
    func isGuestConnected() -> JSONValue {
        return .object(["connected": .bool(false)])
    }
    func getHostMemory() -> JSONValue {
        return .object(["totalBytes": .int(0), "totalMB": .int(0), "totalMb": .int(0)])
    }
    func diagnostics() -> JSONValue {
        return .object([
            "serviceVersion": .string(VMProtoConstants.daemonVersion),
            "platform": .string("unsupported"),
            "vmState": .string("stopped"),
            "guestConnected": .bool(false),
            "activeShares": .int(0),
            "bundleReady": .bool(false),
        ])
    }
    func mountPath(_ params: MountPathParams) throws -> JSONValue {
        throw VMProtoError.rpcError(code: RPCErrorCode.internalError, message: "navis-vm-darwin requires macOS 13+")
    }
    func forwardToGuest(method: String, params: JSONValue?, timeoutSec: TimeInterval = 30) throws -> JSONValue {
        throw VMProtoError.rpcError(code: RPCErrorCode.guestNotConnected, message: "navis-vm-darwin requires macOS 13+")
    }
}

#endif
