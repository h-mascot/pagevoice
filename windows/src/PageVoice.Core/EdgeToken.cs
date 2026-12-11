using System.Buffers.Binary;
using System.Globalization;
using System.Numerics;
using System.Text;

namespace PageVoice.Core;

// Port of edgeSecMsGecV2 in lib/pv-utils.js, pinned to the same test vectors.
internal static class EdgeToken
{
    private const long WinEpochSeconds = 11_644_473_600;
    private const uint Round14Constant = 0xc9dc06a7;
    private const uint Sigma1Xor = 0x000b92c0;
    private const uint Sigma0Xor = 0x059c0b80;
    private const uint Cs64Factor = 0x82893933;
    private const uint Cs64Adjustment0 = 0xf2f90b1a;
    private const uint Cs64Adjustment1 = 0x0b1a0000;

    private static readonly uint[] K =
    [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    private static readonly uint[] Iv = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    private static readonly uint[] Block1Registers = [0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a, 0x6c006f49, 0x04bd35ab, 0xfeb0a7e4, 0x03effbd2];
    private static readonly uint[] SchedulePrefix =
    [
        0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba, 0xa622ee8c, 0xd1dd9491, 0xc0dd25a0, 0xf9e70ab6,
        0xf0c31573, 0x7058ce4e, 0x7188e606, 0x00e5ab33, 0xd258b060, 0x72766564,
    ];
    private static readonly (uint Coefficient, uint Offset)[] Cs64Coefficients =
    [
        (0xe82e91b1, 0xb32700d0), (0x44de24c6, 0x88dff51d), (0x3beb65bc, 0x29514038), (0xc89c5933, 0xb328cbdf),
        (0x8d1ec211, 0xd405b4d5), (0x314ef5d5, 0x26e55f3c), (0xe92491b1, 0x607801c6), (0xf0a5b9d5, 0x82b2c1fb),
        (0x06064cf3, 0xfa51a3da), (0xda79fa60, 0x207cc464), (0xbed20560, 0x3c3c74f3), (0x89f9c9f8, 0xd2d14b61),
        (0x35fa38c6, 0xbb04a2c1), (0xcb49e3c6, 0xc5626167),
    ];

    public static string Create(double unixSeconds, string trustedClientToken)
    {
        var ticks = (long)Math.Floor(unixSeconds) + WinEpochSeconds;
        ticks -= ticks % 300;
        var data = Encoding.UTF8.GetBytes((ticks * 10_000_000).ToString(CultureInfo.InvariantCulture) + trustedClientToken);
        var digest = Digest(data);
        var (a, b) = Cs64Words(data, digest);
        return $"{BinaryPrimitives.ReverseEndianness(a):X8}{BinaryPrimitives.ReverseEndianness(b):X8}-{Convert.ToHexString(digest)}";
    }

    private static uint Rotr(uint x, int n) => BitOperations.RotateRight(x, n);
    private static uint Rotl16(uint x) => BitOperations.RotateLeft(x, 16);
    private static uint BigSigma0(uint x) => Rotr(x, 2) ^ Rotr(x, 13) ^ Rotr(x, 22);
    private static uint BigSigma1(uint x) => Rotr(x, 6) ^ Rotr(x, 11) ^ Rotr(x, 25);
    private static uint SmallSigma0(uint x) => Rotr(x, 7) ^ Rotr(x, 18) ^ (x >> 3);
    private static uint SmallSigma1(uint x) => Rotr(x, 17) ^ Rotr(x, 19) ^ (x >> 10);
    private static uint Be32(byte[] bytes, int offset) => BinaryPrimitives.ReadUInt32BigEndian(bytes.AsSpan(offset));

    private static void ExpandSchedule(uint[] w, int from)
    {
        for (var i = from; i < 64; i++) w[i] = SmallSigma1(w[i - 2]) + w[i - 7] + SmallSigma0(w[i - 15]) + w[i - 16];
    }

    private static uint[] Rounds(uint[] registers, uint[] w, int firstRound, uint? round14)
    {
        uint a = registers[0], b = registers[1], c = registers[2], d = registers[3];
        uint e = registers[4], f = registers[5], g = registers[6], h = registers[7];
        for (var i = firstRound; i < 64; i++)
        {
            var k = i == 14 && round14 is { } special ? special : K[i];
            var t1 = h + BigSigma1(e) + ((e & f) ^ (~e & g)) + k + w[i];
            var t2 = BigSigma0(a) + ((a & b) ^ (a & c) ^ (b & c));
            h = g; g = f; f = e; e = d + t1; d = c; c = b; b = a; a = t1 + t2;
        }
        return [a, b, c, d, e, f, g, h];
    }

    private static uint[] Block1State(byte[] data)
    {
        var w = new uint[64];
        w[14] = (uint)(data[0] << 16 | data[1] << 8 | data[2]);
        w[15] = Be32(data, 3);
        for (var i = 16; i < 30; i++)
        {
            var value = SchedulePrefix[i - 16];
            value += i == 16 ? SmallSigma1(w[i - 2]) ^ Sigma1Xor : SmallSigma1(w[i - 2]);
            if (i - 7 >= 14) value += w[i - 7];
            if (i - 15 >= 14) value += i == 29 ? SmallSigma0(w[i - 15]) ^ Sigma0Xor : SmallSigma0(w[i - 15]);
            w[i] = value;
        }
        w[30] = SmallSigma1(w[28]) + w[23] + SmallSigma0(w[15]) + w[14] + Round14Constant - K[14];
        ExpandSchedule(w, 31);
        var working = Rounds(Block1Registers, w, 14, Round14Constant);
        return [.. working.Zip(Iv, (x, iv) => x + iv)];
    }

    private static byte[] Digest(byte[] data)
    {
        var state = Block1State(data);
        var total = 57 + data.Length;
        var padZeros = ((55 - total) % 64 + 64) % 64;
        var padded = new byte[data.Length - 7 + 1 + padZeros + 8];
        data.AsSpan(7).CopyTo(padded);
        padded[data.Length - 7] = 0x80;
        BinaryPrimitives.WriteUInt64BigEndian(padded.AsSpan(padded.Length - 8), (ulong)total * 8);

        var w = new uint[64];
        for (var offset = 0; offset < padded.Length; offset += 64)
        {
            for (var i = 0; i < 16; i++) w[i] = Be32(padded, offset + i * 4);
            ExpandSchedule(w, 16);
            var working = Rounds(state, w, 0, null);
            for (var i = 0; i < 8; i++) state[i] += working[i];
        }
        var digest = new byte[32];
        for (var i = 0; i < 8; i++) BinaryPrimitives.WriteUInt32BigEndian(digest.AsSpan(i * 4), state[i]);
        return digest;
    }

    private static (uint, uint) Cs64Words(byte[] data, byte[] digest)
    {
        var keyA = BinaryPrimitives.ReadUInt32LittleEndian(digest) | 1;
        var keyB = BinaryPrimitives.ReadUInt32LittleEndian(digest.AsSpan(4)) | 1;
        var factorA = keyA * Cs64Factor;
        var factorB = keyB * Cs64Factor;

        var terms = new List<uint>();
        var offsets = new List<uint>();
        for (var i = 0; i < Cs64Coefficients.Length; i++)
        {
            terms.Add(Cs64Coefficients[i].Coefficient * (i % 2 == 0 ? factorA : factorB));
            offsets.Add(Cs64Coefficients[i].Offset);
        }

        var count = (data.Length + 1 + 3) / 4;
        var words = new uint[count + count % 2];
        for (var i = 0; i < data.Length; i++) words[(i + 1) >> 2] |= (uint)data[i] << (((i + 1) & 3) * 8);

        for (var i = 0; i < words.Length; i++)
        {
            var even = i % 2 == 0;
            var term = words[i] * (even ? keyA : keyB);
            var offset = Rotl16(words[i]) * (even ? 0xef0569fb : 0xc31713db);
            if (i == 0)
            {
                term += Cs64Adjustment0 * factorA;
                offset += Cs64Adjustment1;
            }
            terms.Add(term);
            offsets.Add(offset);
        }

        uint swapAcc = 0, swapLast = 0, state = 0, acc = 0;
        for (var i = 0; i < terms.Count; i += 2)
        {
            uint x = terms[i], y = terms[i + 1];
            var q = Rotl16(offsets[i] + x) * 0x76f50f34;
            swapAcc += Rotl16(q) * 0xc3efea97 + q;
            q = Rotl16(offsets[i + 1] + y) * 0x1881ce3c;
            swapLast = Rotl16(q) * 0x35bd1ec9 + q;
            swapAcc += swapLast;

            state = state * keyA + x;
            state = Rotl16(state) * 0xcf98b111;
            state = Rotl16(state) * 0x87085b9f;
            state = Rotl16(state) * 0x12ceb96d;
            state = Rotl16(state) * 0x257e1d83;
            acc += state;
            var t = state * keyB + y;
            t = Rotl16(t) * 0xa27416f5;
            t = Rotl16(t) * 0xd38396ff;
            t = Rotl16(t) * 0x7c932b89;
            state = Rotl16(t) * 0xbfa49f69;
            acc += state;
        }
        return (swapLast ^ state, swapAcc ^ acc);
    }
}
