import Foundation
import CommonCrypto

/// AES-256-XTS via CommonCrypto (kCCModeXTS), plus the inf512-v1 XTS envelope with HMAC-SHA-512.
public enum Inf5Xts {
    public static func tweak(fromSector s: UInt64) -> Data {
        var d = Data(count: 16)
        for i in 0..<8 { d[i] = UInt8((s >> (8 * UInt64(i))) & 0xff) }
        return d
    }

    public static func crypt(key: Data, tweak: Data, data: Data, encrypt: Bool) throws -> Data {
        guard key.count == 64, tweak.count == 16, data.count >= 16 else { throw Inf5Error.badKey }
        let k1 = key.prefix(32), k2 = key.suffix(32)
        guard k1 != k2 else { throw Inf5Error.badKey } // equal halves rejected
        var ref: CCCryptorRef?
        let st = k1.withUnsafeBytes { a in k2.withUnsafeBytes { b in tweak.withUnsafeBytes { t in
            CCCryptorCreateWithMode(CCOperation(encrypt ? kCCEncrypt : kCCDecrypt), CCMode(kCCModeXTS),
                CCAlgorithm(kCCAlgorithmAES), CCPadding(ccNoPadding), t.baseAddress,
                a.baseAddress, 32, b.baseAddress, 32, 0, CCModeOptions(0), &ref) } } }
        guard st == kCCSuccess, let c = ref else { throw Inf5Error.badKey }
        defer { CCCryptorRelease(c) }
        var out = Data(count: data.count); var moved = 0
        let r = out.withUnsafeMutableBytes { o in data.withUnsafeBytes { i in
            CCCryptorUpdate(c, i.baseAddress, data.count, o.baseAddress, o.count, &moved) } }
        guard r == kCCSuccess, moved == data.count else { throw Inf5Error.badKey }
        return out
    }

    public static func seal(master: Data, info: String, plaintext: Data, tweak: Data, salt: Data? = nil) throws -> Data {
        guard master.count == Inf5.masterLen else { throw Inf5Error.badKey }
        let salt = salt ?? Data((0..<Inf5.saltLen).map { _ in UInt8.random(in: 0...255) })
        let okm = Inf5.hkdf(master, salt: salt, info: info, length: 128)
        let ct = try crypt(key: okm.prefix(64), tweak: tweak, data: plaintext, encrypt: true)
        let body = Inf5.header(2) + salt + tweak + ct
        return body + Inf5.hmac(okm.suffix(64), body + Data(info.utf8))
    }

    public static func open(master: Data, info: String, envelope e: Data) throws -> Data {
        guard master.count == Inf5.masterLen else { throw Inf5Error.badKey }
        let e = Data(e)
        try Inf5.checkHeader(e, alg: 2)
        guard e.count >= 8 + 32 + 16 + 16 + 64 else { throw Inf5Error.badEnvelope }
        let okm = Inf5.hkdf(master, salt: e.subdata(in: 8..<40), info: info, length: 128)
        let body = e.subdata(in: 0..<(e.count - 64))
        let want = Inf5.hmac(okm.suffix(64), body + Data(info.utf8))
        // constant-time compare
        var diff: UInt8 = 0
        for (a, b) in zip(want, e.suffix(64)) { diff |= a ^ b }
        guard diff == 0 else { throw Inf5Error.authFailed }
        return try crypt(key: okm.prefix(64), tweak: body.subdata(in: 40..<56),
                         data: body.subdata(in: 56..<body.count), encrypt: false)
    }
}
