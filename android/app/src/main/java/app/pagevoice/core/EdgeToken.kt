package app.pagevoice.core

import kotlin.math.floor

// Port of edgeSecMsGecV2 in lib/pv-utils.js (reference: rany2/edge-tts generate_sec_ms_gec_v2).
// EdgeTtsTest pins it to the same vectors as lib/pv-utils.test.js.
internal object EdgeToken {
    private const val WINDOWS_EPOCH_SECONDS = 11_644_473_600L

    private val k = listOf(
        0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u, 0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
        0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u, 0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
        0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu, 0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
        0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u, 0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
        0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u, 0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
        0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u, 0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
        0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u, 0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
        0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u, 0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u,
    )
    private val iv = listOf(0x6a09e667u, 0xbb67ae85u, 0x3c6ef372u, 0xa54ff53au, 0x510e527fu, 0x9b05688cu, 0x1f83d9abu, 0x5be0cd19u)
    private val block1Registers = listOf(0xfd9fbea2u, 0x91243ce7u, 0xbe499094u, 0xcd2e1e0au, 0x6c006f49u, 0x04bd35abu, 0xfeb0a7e4u, 0x03effbd2u)
    private val schedulePrefix = listOf(
        0xeb24bf9eu, 0x1558691fu, 0xa0c09ee2u, 0x0cfa32bau, 0xa622ee8cu, 0xd1dd9491u, 0xc0dd25a0u, 0xf9e70ab6u,
        0xf0c31573u, 0x7058ce4eu, 0x7188e606u, 0x00e5ab33u, 0xd258b060u, 0x72766564u,
    )
    private const val ROUND_14_CONSTANT = 0xc9dc06a7u
    private const val SIGMA_1_XOR = 0x000b92c0u
    private const val SIGMA_0_XOR = 0x059c0b80u
    private val cs64Coefficients = listOf(
        0xe82e91b1u to 0xb32700d0u, 0x44de24c6u to 0x88dff51du, 0x3beb65bcu to 0x29514038u, 0xc89c5933u to 0xb328cbdfu,
        0x8d1ec211u to 0xd405b4d5u, 0x314ef5d5u to 0x26e55f3cu, 0xe92491b1u to 0x607801c6u, 0xf0a5b9d5u to 0x82b2c1fbu,
        0x06064cf3u to 0xfa51a3dau, 0xda79fa60u to 0x207cc464u, 0xbed20560u to 0x3c3c74f3u, 0x89f9c9f8u to 0xd2d14b61u,
        0x35fa38c6u to 0xbb04a2c1u, 0xcb49e3c6u to 0xc5626167u,
    )
    private const val CS64_FACTOR = 0x82893933u
    private const val CS64_ADJUSTMENT_0 = 0xf2f90b1au
    private const val CS64_ADJUSTMENT_1 = 0x0b1a0000u

    private fun rotl16(x: UInt) = x.rotateLeft(16)
    private fun bigSigma0(x: UInt) = x.rotateRight(2) xor x.rotateRight(13) xor x.rotateRight(22)
    private fun bigSigma1(x: UInt) = x.rotateRight(6) xor x.rotateRight(11) xor x.rotateRight(25)
    private fun smallSigma0(x: UInt) = x.rotateRight(7) xor x.rotateRight(18) xor (x shr 3)
    private fun smallSigma1(x: UInt) = x.rotateRight(17) xor x.rotateRight(19) xor (x shr 10)

    private fun ByteArray.u(index: Int): UInt = this[index].toUByte().toUInt()
    private fun be32(b: ByteArray, at: Int): UInt = (b.u(at) shl 24) or (b.u(at + 1) shl 16) or (b.u(at + 2) shl 8) or b.u(at + 3)
    private fun le32(b: ByteArray, at: Int): UInt = (b.u(at + 3) shl 24) or (b.u(at + 2) shl 16) or (b.u(at + 1) shl 8) or b.u(at)

    private fun expandSchedule(w: Array<UInt>, from: Int) {
        for (i in maxOf(from, 16) until 64) w[i] = smallSigma1(w[i - 2]) + w[i - 7] + smallSigma0(w[i - 15]) + w[i - 16]
    }

    private fun rounds(registers: List<UInt>, w: Array<UInt>, firstRound: Int, round14: UInt?): List<UInt> {
        var (a, b, c, d) = registers
        var (e, f, g, h) = registers.drop(4)
        for (i in firstRound until 64) {
            val constant = if (i == 14 && round14 != null) round14 else k[i]
            val t1 = h + bigSigma1(e) + ((e and f) xor (e.inv() and g)) + constant + w[i]
            val t2 = bigSigma0(a) + ((a and b) xor (a and c) xor (b and c))
            h = g; g = f; f = e; e = d + t1; d = c; c = b; b = a; a = t1 + t2
        }
        return listOf(a, b, c, d, e, f, g, h)
    }

    private fun block1State(data: ByteArray): List<UInt> {
        val w = Array(64) { 0u }
        w[14] = (data.u(0) shl 16) or (data.u(1) shl 8) or data.u(2)
        w[15] = be32(data, 3)
        for (i in 16 until 30) {
            var value = schedulePrefix[i - 16]
            value += if (i == 16) smallSigma1(w[i - 2]) xor SIGMA_1_XOR else smallSigma1(w[i - 2])
            if (i - 7 >= 14) value += w[i - 7]
            if (i - 15 >= 14) value += if (i == 29) smallSigma0(w[i - 15]) xor SIGMA_0_XOR else smallSigma0(w[i - 15])
            w[i] = value
        }
        w[30] = smallSigma1(w[28]) + w[23] + smallSigma0(w[15]) + w[14] + ROUND_14_CONSTANT - k[14]
        expandSchedule(w, 31)
        return rounds(block1Registers, w, 14, ROUND_14_CONSTANT).zip(iv) { x, y -> x + y }
    }

    private fun digest(data: ByteArray): ByteArray {
        var state = block1State(data)
        val bitLength = (57L + data.size) * 8
        val zeros = (55 - (57 + data.size)).mod(64)
        val padded = data.copyOfRange(7, data.size) + 0x80.toByte() + ByteArray(zeros) +
            ByteArray(8) { (bitLength shr (56 - it * 8)).toByte() }
        for (offset in padded.indices step 64) {
            val w = Array(64) { if (it < 16) be32(padded, offset + it * 4) else 0u }
            expandSchedule(w, 16)
            state = state.zip(rounds(state, w, 0, null)) { x, y -> x + y }
        }
        return ByteArray(32) { (state[it / 4] shr (24 - it % 4 * 8)).toByte() }
    }

    private fun cs64Words(data: ByteArray, digest: ByteArray): Pair<UInt, UInt> {
        val keyA = le32(digest, 0) or 1u
        val keyB = le32(digest, 4) or 1u
        val factorA = keyA * CS64_FACTOR
        val factorB = keyB * CS64_FACTOR
        val terms = cs64Coefficients.mapIndexed { i, (coefficient, _) -> coefficient * (if (i % 2 == 0) factorA else factorB) }.toMutableList()
        val offsets = cs64Coefficients.map { it.second }.toMutableList()

        val count = (data.size + 1 + 3) / 4
        val words = Array(count + count % 2) { 0u }
        for (i in data.indices) words[(i + 1) shr 2] = words[(i + 1) shr 2] or (data.u(i) shl (((i + 1) and 3) * 8))
        words.forEachIndexed { index, word ->
            val even = index % 2 == 0
            var term = word * (if (even) keyA else keyB)
            var offset = rotl16(word) * (if (even) 0xef0569fbu else 0xc31713dbu)
            if (index == 0) {
                term += CS64_ADJUSTMENT_0 * factorA
                offset += CS64_ADJUSTMENT_1
            }
            terms += term
            offsets += offset
        }

        var swapAcc = 0u
        var swapLast = 0u
        var state = 0u
        var acc = 0u
        for (index in terms.indices step 2) {
            val x = terms[index]
            val y = terms[index + 1]
            var q = rotl16(offsets[index] + x) * 0x76f50f34u
            swapAcc += rotl16(q) * 0xc3efea97u + q
            q = rotl16(offsets[index + 1] + y) * 0x1881ce3cu
            swapLast = rotl16(q) * 0x35bd1ec9u + q
            swapAcc += swapLast

            state = state * keyA + x
            for (factor in listOf(0xcf98b111u, 0x87085b9fu, 0x12ceb96du, 0x257e1d83u)) state = rotl16(state) * factor
            acc += state
            state = state * keyB + y
            for (factor in listOf(0xa27416f5u, 0xd38396ffu, 0x7c932b89u, 0xbfa49f69u)) state = rotl16(state) * factor
            acc += state
        }
        return (swapLast xor state) to (swapAcc xor acc)
    }

    private fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02X".format(it.toInt() and 0xff) }
    private fun littleEndian(word: UInt) = ByteArray(4) { (word shr (it * 8)).toByte() }

    fun token(unixSeconds: Double, trustedClientToken: String): String {
        val seconds = floor(unixSeconds).toLong() + WINDOWS_EPOCH_SECONDS
        val data = ((seconds - seconds % 300) * 10_000_000).toString().plus(trustedClientToken).encodeToByteArray()
        val digest = digest(data)
        val (a, b) = cs64Words(data, digest)
        return hex(littleEndian(a)) + hex(littleEndian(b)) + "-" + hex(digest)
    }
}
