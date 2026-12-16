import Foundation

#if canImport(Darwin)
import Darwin
#elseif canImport(Glibc)
import Glibc
#endif

/// Wire-protocol constants matching `services/pkg/vmproto`.
enum VMProtoConstants {
    static let maxFrameSize: UInt32 = 16 * 1024 * 1024 // 16 MiB
    static let defaultGuestVsockPort: UInt32 = 49152
    static let defaultNetworkVsockPort: UInt32 = 49153
    static let defaultSharedTag = "navis-host"
    static let daemonVersion = "0.1.0"
    static let defaultExecTimeoutMs = 30_000
    static let maxExecTimeoutMs = 300_000
}

enum VMProtoError: Error, CustomStringConvertible {
    case frameTooLarge(UInt32)
    case unexpectedEOF
    case ioError(Int32, String)
    case invalidJSON(String)
    case rpcError(code: Int, message: String, data: JSONValue? = nil)

    var description: String {
        switch self {
        case .frameTooLarge(let size):
            return "frame size \(size) exceeds maximum \(VMProtoConstants.maxFrameSize)"
        case .unexpectedEOF:
            return "unexpected EOF while reading vmproto frame"
        case .ioError(let code, let context):
            return "\(context): errno=\(code) (\(String(cString: strerror(code))))"
        case .invalidJSON(let detail):
            return "invalid vmproto JSON: \(detail)"
        case .rpcError(let code, let message, _):
            return "rpc error (\(code)): \(message)"
        }
    }
}

/// 4-byte big-endian unsigned uint32 length-prefixed framing matching `services/pkg/vmproto`.
enum FrameCodec {
    static func encode(_ payload: Data) throws -> Data {
        guard payload.count <= Int(VMProtoConstants.maxFrameSize) else {
            throw VMProtoError.frameTooLarge(UInt32(min(payload.count, Int(UInt32.max))))
        }
        var lengthBE = UInt32(payload.count).bigEndian
        var framed = Data(capacity: 4 + payload.count)
        withUnsafeBytes(of: &lengthBE) { framed.append(contentsOf: $0) }
        framed.append(payload)
        return framed
    }

    /// Reads one complete length-prefixed frame from a blocking file descriptor.
    /// Returns `nil` on clean EOF before the header begins.
    static func readFrame(from fd: Int32) throws -> Data? {
        var header = [UInt8](repeating: 0, count: 4)
        let headerRead = try readExact(fd: fd, buffer: &header, allowCleanEOFAtStart: true)
        if headerRead == 0 {
            return nil
        }

        let length = (UInt32(header[0]) << 24)
            | (UInt32(header[1]) << 16)
            | (UInt32(header[2]) << 8)
            | UInt32(header[3])

        guard length <= VMProtoConstants.maxFrameSize else {
            throw VMProtoError.frameTooLarge(length)
        }
        if length == 0 {
            return Data()
        }

        var payload = [UInt8](repeating: 0, count: Int(length))
        _ = try readExact(fd: fd, buffer: &payload, allowCleanEOFAtStart: false)
        return Data(payload)
    }

    static func writeFrame(_ payload: Data, to fd: Int32) throws {
        let framed = try encode(payload)
        try writeAll(fd: fd, data: framed)
    }

    private static func readExact(
        fd: Int32,
        buffer: inout [UInt8],
        allowCleanEOFAtStart: Bool
    ) throws -> Int {
        let total = buffer.count
        var offset = 0
        while offset < total {
            let n: Int = buffer.withUnsafeMutableBytes { rawBuf in
                guard let base = rawBuf.baseAddress else { return -1 }
                return read(fd, base.advanced(by: offset), total - offset)
            }
            if n > 0 {
                offset += n
            } else if n == 0 {
                if offset == 0 && allowCleanEOFAtStart {
                    return 0
                }
                throw VMProtoError.unexpectedEOF
            } else {
                let err = errno
                if err == EINTR {
                    continue
                }
                throw VMProtoError.ioError(err, "read failed")
            }
        }
        return offset
    }

    private static func writeAll(fd: Int32, data: Data) throws {
        let total = data.count
        var offset = 0
        try data.withUnsafeBytes { rawBuf in
            guard let base = rawBuf.baseAddress else { return }
            while offset < total {
                let n = write(fd, base.advanced(by: offset), total - offset)
                if n > 0 {
                    offset += n
                } else if n < 0 {
                    let err = errno
                    if err == EINTR {
                        continue
                    }
                    throw VMProtoError.ioError(err, "write failed")
                }
            }
        }
    }
}

/// JSON value wrapper for dynamic JSON-RPC 2.0 IDs, params, and results.
enum JSONValue: Codable, Equatable, @unchecked Sendable {
    case null
    case bool(Bool)
    case int(Int64)
    case double(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let b = try? container.decode(Bool.self) {
            self = .bool(b)
        } else if let i = try? container.decode(Int64.self) {
            self = .int(i)
        } else if let d = try? container.decode(Double.self) {
            self = .double(d)
        } else if let s = try? container.decode(String.self) {
            self = .string(s)
        } else if let arr = try? container.decode([JSONValue].self) {
            self = .array(arr)
        } else if let obj = try? container.decode([String: JSONValue].self) {
            self = .object(obj)
        } else {
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "Unsupported JSON value")
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .null:
            try container.encodeNil()
        case .bool(let b):
            try container.encode(b)
        case .int(let i):
            try container.encode(i)
        case .double(let d):
            try container.encode(d)
        case .string(let s):
            try container.encode(s)
        case .array(let arr):
            try container.encode(arr)
        case .object(let obj):
            try container.encode(obj)
        }
    }

    var objectValue: [String: JSONValue]? {
        if case .object(let map) = self { return map }
        return nil
    }

    var arrayValue: [JSONValue]? {
        if case .array(let arr) = self { return arr }
        return nil
    }

    var stringValue: String? {
        if case .string(let s) = self { return s }
        return nil
    }

    var boolValue: Bool? {
        if case .bool(let b) = self { return b }
        return nil
    }

    var intValue: Int? {
        switch self {
        case .int(let i):
            return Int(i)
        case .double(let d):
            return Int(exactly: d)
        default:
            return nil
        }
    }
}

struct RPCErrorObject: Codable {
    let code: Int
    let message: String
    let data: JSONValue?

    init(code: Int, message: String, data: JSONValue? = nil) {
        self.code = code
        self.message = message
        self.data = data
    }
}

/// Unified JSON-RPC 2.0 envelope supporting requests, responses, and event notifications.
struct RPCMessage: Codable {
    let jsonrpc: String
    let id: JSONValue?
    let method: String?
    let params: JSONValue?
    let result: JSONValue?
    let error: RPCErrorObject?

    static func request(id: JSONValue, method: String, params: JSONValue? = nil) -> RPCMessage {
        RPCMessage(jsonrpc: "2.0", id: id, method: method, params: params, result: nil, error: nil)
    }

    static func response(id: JSONValue?, result: JSONValue) -> RPCMessage {
        RPCMessage(jsonrpc: "2.0", id: id, method: nil, params: nil, result: result, error: nil)
    }

    static func failure(id: JSONValue?, code: Int, message: String, data: JSONValue? = nil) -> RPCMessage {
        RPCMessage(
            jsonrpc: "2.0",
            id: id,
            method: nil,
            params: nil,
            result: nil,
            error: RPCErrorObject(code: code, message: message, data: data)
        )
    }

    static func notification(method: String, params: JSONValue) -> RPCMessage {
        RPCMessage(jsonrpc: "2.0", id: nil, method: method, params: params, result: nil, error: nil)
    }
}

/// Typed `configure` RPC parameters for the 4-disk Linux Micro-VM bundle.
struct VMConfigureParams: Codable {
    let vmlinuxPath: String
    let initrdPath: String
    let rootfsPath: String
    let navisBinPath: String
    let sessionDataPath: String
    let cpuCount: Int?
    let memoryMB: Int?
    let cmdline: String?
    let vsockGuestPort: UInt32?
    let networkVsockPort: UInt32?
    let sharedTag: String?
    let consoleLogPath: String?
}

/// Typed `mountPath` RPC parameters (`mode`: `"ro" | "rw" | "rwd" | "off"`).
struct MountPathParams: Codable {
    let sessionId: String?
    let shareName: String?
    let hostPath: String?
    let guestPath: String?
    let name: String?
    let mode: String
    let hideGlobs: [String]?
    let hidePatterns: [String]?

    var resolvedShareName: String {
        if let explicit = shareName, !explicit.isEmpty {
            return explicit
        }
        if let explicit = name, !explicit.isEmpty {
            return explicit
        }
        if let gp = guestPath, !gp.isEmpty {
            return URL(fileURLWithPath: gp).lastPathComponent
        }
        if let hp = hostPath, !hp.isEmpty {
            return URL(fileURLWithPath: hp).lastPathComponent
        }
        return ""
    }

    var resolvedHideGlobs: [String]? {
        if let globs = hideGlobs, !globs.isEmpty {
            return globs
        }
        if let patterns = hidePatterns, !patterns.isEmpty {
            return patterns
        }
        return nil
    }
}

enum RPCErrorCode {
    static let parseError = -32700
    static let invalidRequest = -32600
    static let methodNotFound = -32601
    static let invalidParams = -32602
    static let internalError = -32603

    static let unauthorized = -32001
    static let vmNotConfigured = -32010
    static let vmNotRunning = -32010
    static let bundleMissing = -32011
    static let systemDriveBlocked = -32020
    static let deleteBlocked = -32021
    static let readOnly = -32022
    static let pathBlocked = -32023
    static let processNotFound = -32030
    static let guestNotConnected = -32040
}

func decodeParams<T: Decodable>(_ type: T.Type, from value: JSONValue?) throws -> T {
    guard let value else {
        throw VMProtoError.rpcError(code: RPCErrorCode.invalidParams, message: "missing params")
    }
    let data = try JSONEncoder().encode(value)
    return try JSONDecoder().decode(T.self, from: data)
}

func encodeToJSONValue<T: Encodable>(_ value: T) throws -> JSONValue {
    let data = try JSONEncoder().encode(value)
    return try JSONDecoder().decode(JSONValue.self, from: data)
}
