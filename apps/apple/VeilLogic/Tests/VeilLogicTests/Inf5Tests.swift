#if canImport(CryptoKit)
import XCTest
import Foundation
@testable import VeilLogic

/// The shared inf512-v1 vectors (third_party/inf512-v1/vectors/inf512-v1.json):
/// the Apple core must produce the same bytes as the TypeScript package.
final class Inf5Tests: XCTestCase {
    private func hex(_ s: String) -> Data {
        var d = Data()
        var i = s.startIndex
        while i < s.endIndex {
            let j = s.index(i, offsetBy: 2)
            d.append(UInt8(s[i..<j], radix: 16)!)
            i = j
        }
        return d
    }

    private let master = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f"
    private let salt = "808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f"
    private let info = "inf512-v1|demo|records|id-1"
    private let plaintext = "696e663531322d7631206b6e6f776e20616e7377657220746573743a2061747461636b206174206461776e"

    func testHmacAndHkdfMatchTheVectors() {
        XCTAssertEqual(Inf5.hmac(hex(master), hex(plaintext)),
                       hex("86149063e7cc0d45a012898ebfaea36509fd6ecbd4c141c2b185315aa142f945cbc34bac46c108346a8b2320bd0149e47870d17924b853b579f1f3a46069118f"))
        XCTAssertEqual(Inf5.hkdf(hex(master), salt: hex(salt), info: info, length: 32),
                       hex("cbe3efbc7cca7c87804c2063c755b8047f99eadcffad58820ddae23da816b9f8"))
    }

    func testGcmEnvelopesMatchTheVectorsAndOpen() throws {
        let cases = [
            (plaintext, "494e463501010100808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9fa0a1a2a3a4a5a6a7a8a9aaab50af1ce3b275d2ac3eac593f52cfd6b1b8c0e8b0837aa57351efab6afde1c1ff48f8e553722662ced073a0e61a2f2e5f5fc90bcbaae8a6024de8fe"),
            ("", "494e463501010100808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9fa0a1a2a3a4a5a6a7a8a9aaab0bb4b3966907694e271f9d93a95e7013"),
        ]
        for (pt, env) in cases {
            let sealed = try Inf5.sealGCM(master: hex(master), info: info, plaintext: hex(pt),
                                          salt: hex(salt), nonce: hex("a0a1a2a3a4a5a6a7a8a9aaab"))
            XCTAssertEqual(sealed, hex(env))
            XCTAssertEqual(try Inf5.openGCM(master: hex(master), info: info, envelope: hex(env)), hex(pt))
        }
    }

    func testAMovedOrAlteredEnvelopeDoesNotOpen() throws {
        let env = try Inf5.sealGCM(master: hex(master), info: info, plaintext: hex(plaintext))
        XCTAssertThrowsError(try Inf5.openGCM(master: hex(master), info: "inf512-v1|demo|records|id-2", envelope: env))
        var altered = env
        altered[altered.count - 1] ^= 1
        XCTAssertThrowsError(try Inf5.openGCM(master: hex(master), info: info, envelope: altered))
        XCTAssertThrowsError(try Inf5.sealGCM(master: hex(master), info: info, plaintext: Data(), salt: Data(count: 16)))
        XCTAssertThrowsError(try Inf5.sealGCM(master: Data(count: 32), info: info, plaintext: Data()))
    }
}
#endif
