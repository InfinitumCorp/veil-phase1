// CryptoKit exists on Apple platforms only; on Linux (the VeilLogic gate
// tests in CI) this file compiles to nothing.
#if canImport(CryptoKit)
import Foundation
import CryptoKit

/// inf512-v1 reference (Apple). Byte layout identical to the TypeScript package; see vectors/.
public enum Inf5Error: Error { case badEnvelope, authFailed, badKey, unsupported }

public enum Inf5 {
    public static let formatID = "inf512-v1"
    static let magic: [UInt8] = [0x49, 0x4e, 0x46, 0x35]
    public static let headerLen = 8, saltLen = 32, nonceLen = 12, tagLen = 16, macLen = 64, masterLen = 64

    static func header(_ alg: UInt8) -> Data { Data(magic + [1, alg, 1, 0]) }

    public static func info(product: String, purpose: String, id: String) -> String {
        precondition(![product, purpose, id].contains { $0.contains("|") })
        return "\(formatID)|\(product)|\(purpose)|\(id)"
    }

    static func checkHeader(_ e: Data, alg: UInt8) throws {
        let b = [UInt8](e)
        guard b.count >= headerLen, Array(b[0..<4]) == magic, b[4] == 1, b[6] == 1, b[7] == 0 else { throw Inf5Error.badEnvelope }
        guard b[5] == alg else { throw Inf5Error.unsupported }
    }

    public static func hkdf(_ ikm: Data, salt: Data, info: String, length: Int) -> Data {
        let k = HKDF<SHA512>.deriveKey(inputKeyMaterial: SymmetricKey(data: ikm), salt: salt,
                                       info: Data(info.utf8), outputByteCount: length)
        return k.withUnsafeBytes { Data($0) }
    }

    public static func hmac(_ key: Data, _ data: Data) -> Data {
        Data(HMAC<SHA512>.authenticationCode(for: data, using: SymmetricKey(data: key)))
    }

    public static func sealGCM(master: Data, info: String, plaintext: Data,
                               salt: Data? = nil, nonce: Data? = nil) throws -> Data {
        guard master.count == masterLen else { throw Inf5Error.badKey }
        // openGCM reads the salt as bytes 8..<40: any other length would seal
        // an envelope nobody can open.
        if let salt, salt.count != saltLen { throw Inf5Error.badEnvelope }
        let salt = salt ?? Data((0..<saltLen).map { _ in UInt8.random(in: 0...255) })
        let n = try nonce.map { try AES.GCM.Nonce(data: $0) } ?? AES.GCM.Nonce()
        let h = header(1)
        let key = SymmetricKey(data: hkdf(master, salt: salt, info: info, length: 32))
        let box = try AES.GCM.seal(plaintext, using: key, nonce: n, authenticating: h + Data(info.utf8))
        return h + salt + Data(n) + box.ciphertext + box.tag
    }

    public static func openGCM(master: Data, info: String, envelope e: Data) throws -> Data {
        guard master.count == masterLen else { throw Inf5Error.badKey }
        let e = Data(e) // normalize indices
        try checkHeader(e, alg: 1)
        guard e.count >= headerLen + saltLen + nonceLen + tagLen else { throw Inf5Error.badEnvelope }
        let salt = e.subdata(in: 8..<40), nonce = e.subdata(in: 40..<52)
        let key = SymmetricKey(data: hkdf(master, salt: salt, info: info, length: 32))
        do {
            let box = try AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: nonce),
                                            ciphertext: e.subdata(in: 52..<(e.count - tagLen)),
                                            tag: e.subdata(in: (e.count - tagLen)..<e.count))
            return try AES.GCM.open(box, using: key, authenticating: e.subdata(in: 0..<8) + Data(info.utf8))
        } catch { throw Inf5Error.authFailed }
    }
}
#endif
