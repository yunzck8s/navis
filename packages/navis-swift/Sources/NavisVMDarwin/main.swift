import Foundation

#if canImport(Darwin)
import Darwin
#elseif canImport(Glibc)
import Glibc
#endif

/// Represents one connected Electron Main / CLI client over the Unix Domain Socket.
final class ClientConnection {
    let id: Int64
    let fd: Int32
    private let writeLock = NSLock()
    private let filterLock = NSLock()
    private var eventFilter: Set<String>?
    private var closed = false

    init(id: Int64, fd: Int32) {
        self.id = id
        self.fd = fd
    }

    func setEventFilter(_ events: [String]?) {
        filterLock.lock()
        defer { filterLock.unlock() }
        if let events, !events.isEmpty {
            eventFilter = Set(events)
        } else {
            eventFilter = nil
        }
    }

    func wantsEvent(_ method: String) -> Bool {
        filterLock.lock()
        defer { filterLock.unlock() }
        guard let filter = eventFilter else {
            return true
        }
        return filter.contains(method)
    }

    func send(_ message: RPCMessage) {
        writeLock.lock()
        defer { writeLock.unlock() }
        guard !closed else { return }
        do {
            let payload = try JSONEncoder().encode(message)
            try FrameCodec.writeFrame(payload, to: fd)
        } catch {
            // Peer likely disconnected; reader loop will tear down the client cleanly.
        }
    }

    func close() {
        writeLock.lock()
        defer { writeLock.unlock() }
        guard !closed else { return }
        closed = true
        DarwinOrGlibc.closeFD(fd)
    }
}

private enum DarwinOrGlibc {
    static func closeFD(_ fd: Int32) {
        #if canImport(Darwin)
        Darwin.close(fd)
        #else
        Glibc.close(fd)
        #endif
    }
}

/// Unix Domain Socket server speaking the exact `vmproto` 4-byte big-endian
/// length-prefixed JSON-RPC 2.0 wire protocol for Navis Cowork on macOS.
final class VMProtoUDSServer {
    private let socketPath: String
    private let clientsLock = NSLock()
    private var clients: [Int64: ClientConnection] = [:]
    private var nextClientId: Int64 = 1
    private var listenFD: Int32 = -1
    private var shuttingDown = false

    private lazy var controller: VMController = VMController { [weak self] event in
        self?.broadcast(event)
    }

    init(socketPath: String) {
        self.socketPath = socketPath
    }

    func start() throws {
        let socketDir = (socketPath as NSString).deletingLastPathComponent
        if !socketDir.isEmpty {
            try FileManager.default.createDirectory(
                atPath: socketDir,
                withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700]
            )
        }

        // Remove stale socket file before binding
        unlink(socketPath)

        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else {
            throw VMProtoError.ioError(errno, "socket(AF_UNIX) failed")
        }

        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let pathBytes = Array(socketPath.utf8CString)
        let maxLen = MemoryLayout.size(ofValue: addr.sun_path)
        guard pathBytes.count <= maxLen else {
            DarwinOrGlibc.closeFD(fd)
            throw VMProtoError.rpcError(
                code: RPCErrorCode.invalidParams,
                message: "socket path exceeds sockaddr_un.sun_path limit (\(maxLen) bytes): \(socketPath)"
            )
        }
        withUnsafeMutablePointer(to: &addr.sun_path) { ptr in
            ptr.withMemoryRebound(to: CChar.self, capacity: maxLen) { dst in
                for i in 0..<pathBytes.count {
                    dst[i] = pathBytes[i]
                }
            }
        }

        let bindResult = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                bind(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        guard bindResult == 0 else {
            let err = errno
            DarwinOrGlibc.closeFD(fd)
            throw VMProtoError.ioError(err, "bind(\(socketPath)) failed")
        }

        // Restrict socket permissions strictly to the owning user (0600)
        chmod(socketPath, 0o600)

        guard listen(fd, 16) == 0 else {
            let err = errno
            DarwinOrGlibc.closeFD(fd)
            unlink(socketPath)
            throw VMProtoError.ioError(err, "listen failed")
        }

        self.listenFD = fd

        // Emit structured JSON readiness announcement to stdout for Electron Main
        let ready: [String: Any] = [
            "socket": socketPath,
            "pid": Int(getpid()),
            "version": VMProtoConstants.daemonVersion,
            "protocol": "vmproto-jsonrpc2-be32",
        ]
        if let jsonData = try? JSONSerialization.data(withJSONObject: ready),
           let line = String(data: jsonData, encoding: .utf8) {
            FileHandle.standardOutput.write(Data("\(line)\n".utf8))
        }

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            self?.acceptLoop()
        }
    }

    func shutdown() {
        clientsLock.lock()
        if shuttingDown {
            clientsLock.unlock()
            return
        }
        shuttingDown = true
        let activeClients = Array(clients.values)
        clients.removeAll()
        let fd = listenFD
        listenFD = -1
        clientsLock.unlock()

        _ = try? controller.stopVM(force: false)

        for client in activeClients {
            client.close()
        }
        if fd >= 0 {
            DarwinOrGlibc.closeFD(fd)
        }
        unlink(socketPath)
    }

    private func acceptLoop() {
        while true {
            var peerAddr = sockaddr_un()
            var peerLen = socklen_t(MemoryLayout<sockaddr_un>.size)
            let clientFD = withUnsafeMutablePointer(to: &peerAddr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                    accept(listenFD, sockPtr, &peerLen)
                }
            }

            if clientFD < 0 {
                let err = errno
                if err == EINTR { continue }
                break
            }

            // Security check: require peer UID to match our own effective UID
            #if canImport(Darwin)
            var peerUID: uid_t = 0
            var peerGID: gid_t = 0
            if getpeereid(clientFD, &peerUID, &peerGID) != 0 || peerUID != geteuid() {
                FileHandle.standardError.write(
                    Data("[navis-vm-darwin] rejected unauthorized UDS peer uid=\(peerUID)\n".utf8)
                )
                DarwinOrGlibc.closeFD(clientFD)
                continue
            }
            #endif

            clientsLock.lock()
            let cid = nextClientId
            nextClientId += 1
            let client = ClientConnection(id: cid, fd: clientFD)
            clients[cid] = client
            clientsLock.unlock()

            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                self?.serveClient(client)
            }
        }
    }

    private func serveClient(_ client: ClientConnection) {
        defer {
            clientsLock.lock()
            clients.removeValue(forKey: client.id)
            clientsLock.unlock()
            client.close()
        }

        let decoder = JSONDecoder()
        while true {
            let frame: Data
            do {
                guard let maybeFrame = try FrameCodec.readFrame(from: client.fd) else {
                    return // clean EOF
                }
                frame = maybeFrame
            } catch {
                return
            }

            let request: RPCMessage
            do {
                request = try decoder.decode(RPCMessage.self, from: frame)
            } catch {
                client.send(RPCMessage.failure(
                    id: nil,
                    code: RPCErrorCode.parseError,
                    message: "failed to parse JSON-RPC request: \(error.localizedDescription)"
                ))
                continue
            }

            guard let method = request.method else {
                client.send(RPCMessage.failure(
                    id: request.id,
                    code: RPCErrorCode.invalidRequest,
                    message: "missing JSON-RPC method"
                ))
                continue
            }

            // Dispatch RPC execution concurrently so long-running `exec` calls never
            // block concurrent `kill`, `fsRead`, `fsWrite`, or status calls on the same UDS.
            let reqID = request.id
            let reqParams = request.params
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                guard let self else { return }
                let response = self.dispatch(client: client, method: method, params: reqParams, id: reqID)
                if reqID != nil {
                    client.send(response)
                }
            }
        }
    }

    private static func resolveExecTimeoutSeconds(from params: JSONValue?) -> TimeInterval {
        let requestedMs = params?.objectValue?["timeoutMs"]?.intValue ?? VMProtoConstants.defaultExecTimeoutMs
        let effectiveMs: Int
        if requestedMs <= 0 {
            effectiveMs = VMProtoConstants.defaultExecTimeoutMs
        } else {
            effectiveMs = min(requestedMs, VMProtoConstants.maxExecTimeoutMs)
        }
        return TimeInterval(effectiveMs) / 1000.0 + 10.0
    }

    private func dispatch(client: ClientConnection, method: String, params: JSONValue?, id: JSONValue?) -> RPCMessage {
        do {
            let result: JSONValue
            switch method {
            case "configure":
                let cfg = try decodeParams(VMConfigureParams.self, from: params)
                result = try controller.configure(cfg)

            case "startVM":
                result = try controller.startVM()

            case "stopVM":
                let force = params?.objectValue?["force"]?.boolValue ?? false
                result = try controller.stopVM(force: force)

            case "isRunning":
                result = controller.isRunning()

            case "isGuestConnected":
                result = controller.isGuestConnected()

            case "getHostMemory":
                result = controller.getHostMemory()

            case "mountPath":
                let mount = try decodeParams(MountPathParams.self, from: params)
                result = try controller.mountPath(mount)

            case "subscribeEvents":
                let events = params?.objectValue?["events"]?.arrayValue?.compactMap { $0.stringValue }
                client.setEventFilter(events)
                result = .object(["subscribed": .bool(true)])

            case "diagnostics", "status":
                result = controller.diagnostics()

            // One-shot bounded command execution inside Linux guest: dynamically size
            // vsock wait timeout from `params.timeoutMs` (+ 10s grace).
            case "exec":
                let timeoutSec = Self.resolveExecTimeoutSeconds(from: params)
                result = try controller.forwardToGuest(method: method, params: params, timeoutSec: timeoutSec)

            // Methods executed inside the Linux guest by navis-guestd over AF_VSOCK
            case "fsRead",
                 "fsWrite",
                 "spawn",
                 "writeStdin",
                 "kill",
                 "isProcessRunning",
                 "forwardPort",
                 "refreshProxy",
                 "installCACerts",
                 "syncTime":
                result = try controller.forwardToGuest(method: method, params: params)

            default:
                return RPCMessage.failure(
                    id: id,
                    code: RPCErrorCode.methodNotFound,
                    message: "unknown vmproto method: \(method)"
                )
            }

            return RPCMessage.response(id: id, result: result)
        } catch let protoErr as VMProtoError {
            switch protoErr {
            case .rpcError(let code, let message, let data):
                return RPCMessage.failure(id: id, code: code, message: message, data: data)
            default:
                return RPCMessage.failure(id: id, code: RPCErrorCode.internalError, message: protoErr.description)
            }
        } catch {
            return RPCMessage.failure(
                id: id,
                code: RPCErrorCode.internalError,
                message: error.localizedDescription
            )
        }
    }

    private func broadcast(_ notification: RPCMessage) {
        clientsLock.lock()
        let snapshot = Array(clients.values)
        clientsLock.unlock()

        for client in snapshot {
            if let method = notification.method, !client.wantsEvent(method) {
                continue
            }
            client.send(notification)
        }
    }
}

// MARK: - Entrypoint

func defaultSocketPath() -> String {
    let home = FileManager.default.homeDirectoryForCurrentUser
    return home
        .appendingPathComponent(".navis", isDirectory: true)
        .appendingPathComponent("run", isDirectory: true)
        .appendingPathComponent("navis-vm-darwin.sock")
        .path
}

func printUsage() {
    let text = """
    navis-vm-darwin \(VMProtoConstants.daemonVersion) — macOS Virtualization.framework Micro-VM bridge

    Usage:
      navis-vm-darwin [--socket <path>] [--version] [--help]

    Options:
      --socket <path>   Unix Domain Socket path (default: ~/.navis/run/navis-vm-darwin.sock)
      --version         Print version and exit
      --help            Show this help message
    """
    print(text)
}

signal(SIGPIPE, SIG_IGN)

var socketPath = defaultSocketPath()
let cliArgs = Array(CommandLine.arguments.dropFirst())
var idx = 0
while idx < cliArgs.count {
    switch cliArgs[idx] {
    case "--socket":
        idx += 1
        guard idx < cliArgs.count else {
            FileHandle.standardError.write(Data("error: --socket requires a path\n".utf8))
            exit(2)
        }
        socketPath = cliArgs[idx]
    case "--version":
        print(VMProtoConstants.daemonVersion)
        exit(0)
    case "--help", "-h":
        printUsage()
        exit(0)
    default:
        FileHandle.standardError.write(Data("error: unknown argument '\(cliArgs[idx])'\n".utf8))
        exit(2)
    }
    idx += 1
}

let server = VMProtoUDSServer(socketPath: socketPath)

// Handle SIGINT and SIGTERM gracefully
signal(SIGINT, SIG_IGN)
signal(SIGTERM, SIG_IGN)

let sigIntSource = DispatchSource.makeSignalSource(signal: SIGINT, queue: .main)
let sigTermSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
let handleExit = {
    server.shutdown()
    exit(0)
}
sigIntSource.setEventHandler(handler: handleExit)
sigTermSource.setEventHandler(handler: handleExit)
sigIntSource.resume()
sigTermSource.resume()

do {
    try server.start()
} catch {
    FileHandle.standardError.write(Data("[navis-vm-darwin] fatal: \(error)\n".utf8))
    exit(1)
}

dispatchMain()
