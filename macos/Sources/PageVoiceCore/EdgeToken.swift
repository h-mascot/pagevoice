import Foundation

// Port of edgeSecMsGecV2 in lib/pv-utils.js (reference: rany2/edge-tts generate_sec_ms_gec_v2).
// PageVoiceChecks pins it to the same vectors as lib/pv-utils.test.js.
enum SecMsGecV2 {
    static let winEpochSeconds: Int64 = 11_644_473_600

    static let k: [UInt32] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ]
    static let iv: [UInt32] = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]
    static let block1Registers: [UInt32] = [0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a, 0x6c006f49, 0x04bd35ab, 0xfeb0a7e4, 0x03effbd2]
    static let schedulePrefix: [UInt32] = [
        0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba, 0xa622ee8c, 0xd1dd9491, 0xc0dd25a0, 0xf9e70ab6,
        0xf0c31573, 0x7058ce4e, 0x7188e606, 0x00e5ab33, 0xd258b060, 0x72766564,
    ]
    static let round14Constant: UInt32 = 0xc9dc06a7
    static let sigma1Xor: UInt32 = 0x000b92c0
    static let sigma0Xor: UInt32 = 0x059c0b80
    static let cs64Coefficients: [(UInt32, UInt32)] = [
        (0xe82e91b1, 0xb32700d0), (0x44de24c6, 0x88dff51d), (0x3beb65bc, 0x29514038), (0xc89c5933, 0xb328cbdf),
        (0x8d1ec211, 0xd405b4d5), (0x314ef5d5, 0x26e55f3c), (0xe92491b1, 0x607801c6), (0xf0a5b9d5, 0x82b2c1fb),
        (0x06064cf3, 0xfa51a3da), (0xda79fa60, 0x207cc464), (0xbed20560, 0x3c3c74f3), (0x89f9c9f8, 0xd2d14b61),
        (0x35fa38c6, 0xbb04a2c1), (0xcb49e3c6, 0xc5626167),
    ]
    static let cs64Factor: UInt32 = 0x82893933
    static let cs64Adjustment0: UInt32 = 0xf2f90b1a
    static let cs64Adjustment1: UInt32 = 0x0b1a0000

    static func rotr(_ x: UInt32, _ n: UInt32) -> UInt32 { (x >> n) | (x << (32 - n)) }
    static func rotl16(_ x: UInt32) -> UInt32 { (x << 16) | (x >> 16) }
    static func bigSigma0(_ x: UInt32) -> UInt32 { rotr(x, 2) ^ rotr(x, 13) ^ rotr(x, 22) }
    static func bigSigma1(_ x: UInt32) -> UInt32 { rotr(x, 6) ^ rotr(x, 11) ^ rotr(x, 25) }
    static func smallSigma0(_ x: UInt32) -> UInt32 { rotr(x, 7) ^ rotr(x, 18) ^ (x >> 3) }
    static func smallSigma1(_ x: UInt32) -> UInt32 { rotr(x, 17) ^ rotr(x, 19) ^ (x >> 10) }

    static func be32(_ bytes: [UInt8], _ offset: Int) -> UInt32 {
        UInt32(bytes[offset]) << 24 | UInt32(bytes[offset + 1]) << 16 | UInt32(bytes[offset + 2]) << 8 | UInt32(bytes[offset + 3])
    }

    static func expandSchedule(_ w: inout [UInt32], from: Int) {
        for i in max(from, 16)..<64 {
            w[i] = smallSigma1(w[i - 2]) &+ w[i - 7] &+ smallSigma0(w[i - 15]) &+ w[i - 16]
        }
    }

    static func rounds(_ registers: [UInt32], _ w: [UInt32], firstRound: Int, round14: UInt32?) -> [UInt32] {
        var a = registers[0], b = registers[1], c = registers[2], d = registers[3]
        var e = registers[4], f = registers[5], g = registers[6], h = registers[7]
        for i in firstRound..<64 {
            let kk = (i == 14 && round14 != nil) ? round14! : k[i]
            let t1 = h &+ bigSigma1(e) &+ ((e & f) ^ (~e & g)) &+ kk &+ w[i]
            let t2 = bigSigma0(a) &+ ((a & b) ^ (a & c) ^ (b & c))
            h = g; g = f; f = e; e = d &+ t1; d = c; c = b; b = a; a = t1 &+ t2
        }
        return [a, b, c, d, e, f, g, h]
    }

    static func block1State(_ data: [UInt8]) -> [UInt32] {
        var w = [UInt32](repeating: 0, count: 64)
        w[14] = UInt32(data[0]) << 16 | UInt32(data[1]) << 8 | UInt32(data[2])
        w[15] = be32(data, 3)
        for i in 16..<30 {
            var value = schedulePrefix[i - 16]
            value = value &+ (i == 16 ? (smallSigma1(w[i - 2]) ^ sigma1Xor) : smallSigma1(w[i - 2]))
            if i - 7 >= 14 { value = value &+ w[i - 7] }
            if i - 15 >= 14 { value = value &+ (i == 29 ? (smallSigma0(w[i - 15]) ^ sigma0Xor) : smallSigma0(w[i - 15])) }
            w[i] = value
        }
        w[30] = smallSigma1(w[28]) &+ w[23] &+ smallSigma0(w[15]) &+ w[14] &+ round14Constant &- k[14]
        expandSchedule(&w, from: 31)
        let working = rounds(block1Registers, w, firstRound: 14, round14: round14Constant)
        return zip(working, iv).map { $0 &+ $1 }
    }

    static func digest(_ data: [UInt8]) -> [UInt8] {
        var state = block1State(data)
        let bitLength = UInt64(57 + data.count) * 8
        let padZeros = (((55 - (57 + data.count)) % 64) + 64) % 64
        var padded = Array(data[7...])
        padded.append(0x80)
        padded.append(contentsOf: [UInt8](repeating: 0, count: padZeros))
        for shift in stride(from: 56, through: 0, by: -8) { padded.append(UInt8((bitLength >> UInt64(shift)) & 0xff)) }

        var w = [UInt32](repeating: 0, count: 64)
        for offset in stride(from: 0, to: padded.count, by: 64) {
            for i in 0..<16 { w[i] = be32(padded, offset + i * 4) }
            expandSchedule(&w, from: 16)
            let working = rounds(state, w, firstRound: 0, round14: nil)
            for i in 0..<8 { state[i] = state[i] &+ working[i] }
        }
        return state.flatMap { [UInt8($0 >> 24), UInt8(($0 >> 16) & 0xff), UInt8(($0 >> 8) & 0xff), UInt8($0 & 0xff)] }
    }

    static func cs64Words(_ data: [UInt8], _ digest: [UInt8]) -> (UInt32, UInt32) {
        let keyA = be32(digest, 0).byteSwapped | 1
        let keyB = be32(digest, 4).byteSwapped | 1
        let factorA = keyA &* cs64Factor
        let factorB = keyB &* cs64Factor

        var terms: [UInt32] = []
        var offsets: [UInt32] = []
        for (i, (coefficient, offset)) in cs64Coefficients.enumerated() {
            terms.append(coefficient &* (i % 2 == 0 ? factorA : factorB))
            offsets.append(offset)
        }

        let count = (data.count + 1 + 3) / 4
        var words = [UInt32](repeating: 0, count: count + count % 2)
        for i in 0..<data.count { words[(i + 1) >> 2] |= UInt32(data[i]) << UInt32(((i + 1) & 3) * 8) }

        for (index, word) in words.enumerated() {
            let even = index % 2 == 0
            var term = word &* (even ? keyA : keyB)
            var offset = rotl16(word) &* (even ? 0xef0569fb : 0xc31713db)
            if index == 0 {
                term = term &+ (cs64Adjustment0 &* factorA)
                offset = offset &+ cs64Adjustment1
            }
            terms.append(term)
            offsets.append(offset)
        }

        var swapAcc: UInt32 = 0, swapLast: UInt32 = 0, state: UInt32 = 0, acc: UInt32 = 0
        for index in stride(from: 0, to: terms.count, by: 2) {
            let x = terms[index], y = terms[index + 1]
            var t = rotl16(offsets[index] &+ x)
            var q = t &* 0x76f50f34
            swapAcc = swapAcc &+ (rotl16(q) &* 0xc3efea97 &+ q)
            t = rotl16(offsets[index + 1] &+ y)
            q = t &* 0x1881ce3c
            swapLast = rotl16(q) &* 0x35bd1ec9 &+ q
            swapAcc = swapAcc &+ swapLast

            state = state &* keyA &+ x
            state = rotl16(state) &* 0xcf98b111
            state = rotl16(state) &* 0x87085b9f
            state = rotl16(state) &* 0x12ceb96d
            state = rotl16(state) &* 0x257e1d83
            acc = acc &+ state
            t = state &* keyB &+ y
            t = rotl16(t) &* 0xa27416f5
            t = rotl16(t) &* 0xd38396ff
            t = rotl16(t) &* 0x7c932b89
            state = rotl16(t) &* 0xbfa49f69
            acc = acc &+ state
        }
        return (swapLast ^ state, swapAcc ^ acc)
    }

    static func token(unixSeconds: Double, trustedClientToken: String) -> String {
        var ticks = Int64(floor(unixSeconds)) + winEpochSeconds
        ticks -= ticks % 300
        let data = Array((String(ticks * 10_000_000) + trustedClientToken).utf8)
        let digestBytes = digest(data)
        let (a, b) = cs64Words(data, digestBytes)
        let hex32 = { (word: UInt32) in String(format: "%08X", word.byteSwapped) }
        return hex32(a) + hex32(b) + "-" + digestBytes.map { String(format: "%02X", $0) }.joined()
    }
}
