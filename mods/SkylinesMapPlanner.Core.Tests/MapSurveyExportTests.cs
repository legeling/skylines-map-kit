using System;
using System.Buffers.Binary;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Text;
using System.Text.Json;
using Xunit;

namespace SkylinesMapPlanner.Core.Tests
{
    /// <summary>用独立的标准库读回工程和 PNG，避免用被测编码器自证校验和正确。</summary>
    public sealed class MapSurveyExportTests
    {
        private const string Prefix = "data:image/png;base64,";
        private const string MapName = "湖畔 \"A\"\\山城\n🌊";
        private const int SmallSide = 3;
        private const int HeaderSize = 13;
        private const int BytesPerPixel = 2;
        private const int FilterBytes = 1;
        private const int TypeSize = 4;
        private const int SizeBytes = 4;
        private const int ChecksumBytes = 4;
        private const int BlockHeader = 5;
        private const int ZlibHeader = 2;
        private const int ChannelBits = 8;
        private const uint CrcPolynomial = 0xedb88320u;
        private const uint AdlerPrime = 65521;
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

        private static MapExportInput Example()
        {
            return new MapExportInput
            {
                GameVersion = "cs1",
                MapName = MapName,
                Side = SmallSide,
                SeaLevelM = 12.5f,
                HeightsM = new float[] { -2, 0, 2, 4, 6, 8, 10, 12, 14 },
                WetCells = new byte[] { 1, 0, 1, 0, 0, 0, 0, 1, 1 },
                Lines = new List<MapExportLine>
                {
                    new MapExportLine
                    {
                        Width = 24,
                        Points = new[] { new Point2D(0, 0), new Point2D(1000, 1000) }
                    },
                    new MapExportLine
                    {
                        Transport = "rail",
                        Points = new[] { new Point2D(10, 20), new Point2D(300, 450) }
                    }
                }
            };
        }

        /// <summary>两代图幅、地格、水域位序、原生线条、空白规划与名称转义必须一致。</summary>
        [Theory]
        [InlineData("cs1", 17.28, 9)]
        [InlineData("cs2", 14.336, 23)]
        public void Project(string game, double km, int grid)
        {
            var input = Example();
            input.GameVersion = game;
            using var doc = JsonDocument.Parse(MapSurveyExport.BuildProjectJson(input));
            var root = doc.RootElement;
            Assert.Equal(1, root.GetProperty("projectVersion").GetInt32());
            Assert.Equal("height", root.GetProperty("terrainMode").GetString());
            Assert.Equal(MapName, root.GetProperty("projectName").GetString());
            Assert.Equal(MapSurveyExport.MapId(game, MapName), root.GetProperty("mapId").GetString());
            Assert.Equal(10, System.Linq.Enumerable.Count(root.GetProperty("layers").EnumerateObject()));
            var plan = root.GetProperty("plan");
            Assert.Equal(km, plan.GetProperty("mapSizeKm").GetDouble());
            Assert.Empty(plan.GetProperty("roads").EnumerateArray());
            var survey = root.GetProperty("landscape").GetProperty("survey");
            Assert.Equal(game + "-mod", survey.GetProperty("source").GetProperty("method").GetString());
            Assert.Equal(12.5, survey.GetProperty("seaLevelM").GetDouble());
            Assert.Equal(grid, survey.GetProperty("tiles").GetProperty("gridSide").GetInt32());
            Assert.Equal(grid * grid, survey.GetProperty("tiles").GetProperty("total").GetInt32());
            Assert.Equal(new byte[] { 0x85, 0x01 }, survey.GetProperty("waterMask").GetProperty("bits").GetBytesFromBase64());
            var vectors = root.GetProperty("geojson");
            Assert.Equal(2, vectors.GetProperty("featureCount").GetInt32());
            var lines = vectors.GetProperty("lines");
            Assert.Equal("road", lines[0].GetProperty("kind").GetString());
            Assert.Equal(24, lines[0].GetProperty("width").GetDouble());
            Assert.Equal("rail", lines[1].GetProperty("transport").GetString());
            Assert.False(lines[1].TryGetProperty("width", out _));
            Assert.Equal(450, lines[1].GetProperty("points")[1].GetProperty("y").GetDouble());
        }

        /// <summary>用位运算独立核对每个 PNG 块的 CRC，检查首尾高程和半格量化。</summary>
        [Fact]
        public void Grayscale16()
        {
            byte[] raw = Decode(Example());
            int stride = SmallSide * BytesPerPixel + FilterBytes;
            Assert.Equal(0, raw[0]);
            Assert.Equal(0, BinaryPrimitives.ReadUInt16BigEndian(raw.AsSpan(FilterBytes)));
            Assert.Equal(32768, BinaryPrimitives.ReadUInt16BigEndian(raw.AsSpan(stride + FilterBytes + BytesPerPixel)));
            Assert.Equal(ushort.MaxValue, BinaryPrimitives.ReadUInt16BigEndian(raw.AsSpan(raw.Length - BytesPerPixel)));
        }

        /// <summary>真实默认尺寸跨多个 stored 块，平地仍可由规划器还原到原始海拔。</summary>
        [Fact]
        public void FlatDefaultSize()
        {
            var input = new MapExportInput("cs2", "平原", 0);
            Array.Fill(input.HeightsM, 42f);
            Assert.Equal(512, input.Side);
            using var doc = JsonDocument.Parse(MapSurveyExport.BuildProjectJson(input));
            var elevation = doc.RootElement.GetProperty("elevation");
            Assert.Equal(42, elevation.GetProperty("minM").GetDouble());
            Assert.Equal(43, elevation.GetProperty("maxM").GetDouble());
            byte[] raw = Decode(input);
            Assert.Equal(new byte[input.Side * (input.Side * BytesPerPixel + FilterBytes)], raw);
        }

        /// <summary>纯中文、路径分隔符及超长标题均生成稳定的单段标识。</summary>
        [Fact]
        public void SafeIdentifier()
        {
            string name = new string('a', 200) + "/..\\东";
            string key = MapSurveyExport.MapId("cs1", name);
            Assert.Matches(@"^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$", key);
            Assert.Matches(@"^cs1-[a-z]+-[0-9a-f]{8}$", key);
            Assert.Equal(key, MapSurveyExport.MapId("cs1", name));
            Assert.NotEqual(MapSurveyExport.MapId("cs2", "东"), MapSurveyExport.MapId("cs2", "西"));
        }

        /// <summary>拒绝无效尺寸、非有限高程、非法水域和越界坐标。</summary>
        [Fact]
        public void InvalidSamples()
        {
            var input = Example();
            input.Side = 1;
            Assert.Throws<ArgumentException>(() => MapSurveyExport.BuildProjectJson(input));
            input = Example();
            input.HeightsM[0] = float.NaN;
            Assert.Throws<ArgumentException>(() => MapSurveyExport.BuildProjectJson(input));
            input = Example();
            input.WetCells[0] = 2;
            Assert.Throws<ArgumentException>(() => MapSurveyExport.BuildProjectJson(input));
            input = Example();
            input.Lines[0].Points[0] = new Point2D(-1, 0);
            Assert.Throws<ArgumentException>(() => MapSurveyExport.BuildProjectJson(input));
        }

        private static byte[] Decode(MapExportInput input)
        {
            using var doc = JsonDocument.Parse(MapSurveyExport.BuildProjectJson(input));
            string uri = doc.RootElement.GetProperty("terrain").GetString();
            Assert.StartsWith(Prefix, uri);
            byte[] png = Convert.FromBase64String(uri.Substring(Prefix.Length));
            Assert.Equal(Signature, png.AsSpan(0, Signature.Length).ToArray());
            int offset = Signature.Length;
            byte[] header = ReadChunk(png, ref offset, "IHDR");
            Assert.Equal(HeaderSize, header.Length);
            Assert.Equal(input.Side, BinaryPrimitives.ReadInt32BigEndian(header));
            Assert.Equal(input.Side, BinaryPrimitives.ReadInt32BigEndian(header.AsSpan(SizeBytes)));
            Assert.Equal(new byte[] { 16, 0, 0, 0, 0 }, header.AsSpan(SizeBytes * 2).ToArray());
            byte[] zlib = ReadChunk(png, ref offset, "IDAT");
            Assert.Empty(ReadChunk(png, ref offset, "IEND"));
            Assert.Equal(png.Length, offset);
            byte[] rows = ReadStoredBlocks(zlib);
            int stride = input.Side * BytesPerPixel + FilterBytes;
            Assert.Equal(input.Side * stride, rows.Length);
            for (int row = 0; row < input.Side; row++)
            {
                Assert.Equal(0, rows[row * stride]);
            }
            using var reader = new ZLibStream(new MemoryStream(zlib), CompressionMode.Decompress);
            using var decoded = new MemoryStream();
            reader.CopyTo(decoded);
            Assert.Equal(rows, decoded.ToArray());
            return rows;
        }

        private static byte[] ReadChunk(byte[] png, ref int offset, string expected)
        {
            int length = BinaryPrimitives.ReadInt32BigEndian(png.AsSpan(offset));
            offset += SizeBytes;
            Assert.Equal(expected, Encoding.ASCII.GetString(png, offset, TypeSize));
            uint crc = uint.MaxValue;
            foreach (byte value in png.AsSpan(offset, TypeSize + length))
            {
                crc ^= value;
                for (int bit = 0; bit < ChannelBits; bit++)
                {
                    uint mask = unchecked(0u - (crc & 1u));
                    crc = (crc >> 1) ^ (CrcPolynomial & mask);
                }
            }
            byte[] body = png.AsSpan(offset + TypeSize, length).ToArray();
            offset += TypeSize + length;
            Assert.Equal(~crc, BinaryPrimitives.ReadUInt32BigEndian(png.AsSpan(offset)));
            offset += ChecksumBytes;
            return body;
        }

        private static byte[] ReadStoredBlocks(byte[] zlib)
        {
            Assert.Equal(new byte[] { 0x78, 0x01 }, zlib.AsSpan(0, ZlibHeader).ToArray());
            int offset = ZlibHeader;
            using var stream = new MemoryStream();
            bool last = false;
            while (!last)
            {
                Assert.InRange(zlib[offset], (byte)0, (byte)1);
                last = zlib[offset] == 1;
                ushort count = BinaryPrimitives.ReadUInt16LittleEndian(zlib.AsSpan(offset + 1));
                ushort inverse = BinaryPrimitives.ReadUInt16LittleEndian(zlib.AsSpan(offset + 1 + sizeof(ushort)));
                Assert.Equal(ushort.MaxValue, count ^ inverse);
                offset += BlockHeader;
                stream.Write(zlib, offset, count);
                offset += count;
            }
            Assert.Equal(zlib.Length - ChecksumBytes, offset);
            byte[] rows = stream.ToArray();
            ulong a = 1;
            ulong b = 0;
            foreach (byte value in rows)
            {
                a += value;
                b += a;
            }
            uint expected = (uint)((b % AdlerPrime << 16) | (a % AdlerPrime));
            Assert.Equal(expected, BinaryPrimitives.ReadUInt32BigEndian(zlib.AsSpan(offset)));
            return rows;
        }
    }
}
