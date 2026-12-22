using System;
using System.IO;
using System.Text;

namespace SkylinesMapPlanner.Core
{
    /// <summary>旧版 Mono 没有可靠的原生压缩库，直接封装无压缩的 16 位灰度 PNG。</summary>
    internal static class HeightPng
    {
        private const int ByteBits = 8;
        private const int SampleBits = 16;
        private const int SampleBytes = SampleBits / ByteBits;
        private const int FilterBytes = 1;
        private const int HeaderBytes = 13;
        private const int HeightOffset = 4;
        private const int DepthOffset = 8;
        private const int MaxBlock = ushort.MaxValue;
        private const byte ZlibDeflate = 0x78;
        private const byte ZlibNoCompression = 0x01;
        private const byte Stored = 0;
        private const byte FinalStored = 1;
        private const uint AdlerModulus = 65521;
        private const uint Polynomial = 0xedb88320u;
        private static readonly uint[] CrcTable = MakeTable();
        private static readonly byte[] Signature =
        {
            137,
            80,
            78,
            71,
            13,
            10,
            26,
            10
        };

        /// <summary>先做线性量化，再按 PNG 网络字节序写入灰度样本。每行第一字节为零过滤器。</summary>
        /// <exception cref="ArgumentException">调用方传入的样本长度与边长不符。</exception>
        internal static byte[] Encode(
            float[] heights,
            int side,
            double min,
            double max)
        {
            if (heights.Length != side * side)
            {
                throw new ArgumentException("高度样本数量不符");
            }
            var header = new byte[HeaderBytes];
            PutInt(header, 0, (uint)side);
            PutInt(header, HeightOffset, (uint)side);
            header[DepthOffset] = SampleBits;

            var rows = new byte[side * (FilterBytes + side * SampleBytes)];
            int offset = 0;
            for (int i = 0; i < heights.Length; i++)
            {
                if (i % side == 0)
                {
                    offset += FilterBytes;
                }
                double value = (heights[i] - min) * ushort.MaxValue / (max - min);
                int sample = (int)Math.Round(value, MidpointRounding.AwayFromZero);
                rows[offset++] = (byte)(sample >> ByteBits);
                rows[offset++] = (byte)(sample & byte.MaxValue);
            }

            using (var png = new MemoryStream())
            {
                png.Write(Signature, 0, Signature.Length);
                Chunk(png, "IHDR", header);
                Chunk(png, "IDAT", Store(rows));
                Chunk(png, "IEND", new byte[0]);
                return png.ToArray();
            }
        }

        /// <summary>RFC 1951 的 LEN/NLEN 为小端，zlib 尾部 Adler-32 则对原始行按大端写出。</summary>
        private static byte[] Store(byte[] rows)
        {
            using (var stream = new MemoryStream())
            {
                stream.WriteByte(ZlibDeflate);
                stream.WriteByte(ZlibNoCompression);
                uint a = 1;
                uint b = 0;
                for (int start = 0; start < rows.Length; start += MaxBlock)
                {
                    int count = Math.Min(MaxBlock, rows.Length - start);
                    byte flag = Stored;
                    if (start + count == rows.Length)
                    {
                        flag = FinalStored;
                    }
                    stream.WriteByte(flag);
                    WriteLittleShort(stream, count);
                    WriteLittleShort(stream, MaxBlock - count);
                    stream.Write(rows, start, count);
                    for (int i = start; i < start + count; i++)
                    {
                        a = (a + rows[i]) % AdlerModulus;
                        b = (b + a) % AdlerModulus;
                    }
                }
                WriteInt(stream, (b << SampleBits) | a);
                return stream.ToArray();
            }
        }

        private static void WriteLittleShort(Stream stream, int value)
        {
            stream.WriteByte((byte)(value & byte.MaxValue));
            stream.WriteByte((byte)(value >> ByteBits));
        }

        private static void PutInt(byte[] output, int offset, uint value)
        {
            for (int i = sizeof(uint) - 1; i >= 0; i--)
            {
                output[offset + i] = (byte)(value & byte.MaxValue);
                value >>= ByteBits;
            }
        }

        private static void WriteInt(Stream stream, uint value)
        {
            var word = new byte[sizeof(uint)];
            PutInt(word, 0, value);
            stream.Write(word, 0, word.Length);
        }

        /// <summary>PNG 校验范围包含块名与内容，不含长度和校验字段自身。</summary>
        private static void Chunk(Stream stream, string type, byte[] body)
        {
            var name = Encoding.ASCII.GetBytes(type);
            WriteInt(stream, (uint)body.Length);
            stream.Write(name, 0, name.Length);
            stream.Write(body, 0, body.Length);
            WriteInt(stream, ~UpdateCrc(UpdateCrc(uint.MaxValue, name), body));
        }

        private static uint[] MakeTable()
        {
            var table = new uint[byte.MaxValue + 1];
            for (uint i = 0; i < table.Length; i++)
            {
                uint value = i;
                for (int bit = 0; bit < ByteBits; bit++)
                {
                    if ((value & 1) != 0)
                    {
                        value = (value >> 1) ^ Polynomial;
                    }
                    else
                    {
                        value >>= 1;
                    }
                }
                table[i] = value;
            }
            return table;
        }

        private static uint UpdateCrc(uint crc, byte[] data)
        {
            foreach (byte value in data)
            {
                crc = (crc >> ByteBits) ^ CrcTable[(crc ^ value) & byte.MaxValue];
            }
            return crc;
        }

        /// <summary>地图标识复用 PNG 的 CRC-32，避免同名清洗后不同中文地图共用一个目录。</summary>
        internal static uint Crc32(byte[] data)
        {
            return ~UpdateCrc(uint.MaxValue, data);
        }
    }
}
