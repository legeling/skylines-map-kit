using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace SkylinesMapPlanner.Core
{
    /// <summary>两代游戏共用的严格 JSON 值读取器，避免依赖 Unity 未提供的序列化库。</summary>
    public sealed class MiniJson
    {
        // 递归解析外部文件时必须保护游戏线程栈，规划结构本身只有数层。
        private const int MaxDepth = 128;
        private const int HexDigits = 4;
        private const string HexAlphabet = "0123456789abcdef";
        private const string Escapes = "\"\\/bfnrt";
        private const string Decoded = "\"\\/\b\f\n\r\t";
        private readonly string source;
        private int index;

        private MiniJson(string text)
        {
            source = text;
        }

        /// <summary>读取单个值，数值使用双精度，拒绝尾随内容和重复键。</summary>
        /// <exception cref="FormatException">输入为空、结构过深、编码或语法无效。</exception>
        public static object Parse(string text)
        {
            var reader = new MiniJson(text ?? "");
            var value = reader.Value(0);
            reader.Space();
            reader.Require(reader.index == reader.source.Length);
            return value;
        }

        private FormatException Invalid() => new FormatException("JSON 格式错误，字符位置 " + index);

        private void Require(bool valid)
        {
            if (!valid)
            {
                throw Invalid();
            }
        }

        private void Space()
        {
            while (index < source.Length && " \n\r\t".IndexOf(source[index]) >= 0)
            {
                index++;
            }
        }

        private bool Take(char c)
        {
            if (index >= source.Length || source[index] != c)
            {
                return false;
            }
            index++;
            return true;
        }

        private void Expect(char c) => Require(Take(c));

        /// <summary>按首字符分派，逗号后必须继续读取元素。</summary>
        /// <exception cref="FormatException">缺少成员或标点，或深度超过安全范围。</exception>
        private object Value(int depth)
        {
            Space();
            Require(depth <= MaxDepth && index < source.Length);
            if (Take('{'))
            {
                var obj = new Dictionary<string, object>(StringComparer.Ordinal);
                Space();
                if (Take('}'))
                {
                    return obj;
                }
                do
                {
                    Space();
                    var key = ReadString();
                    Require(!obj.ContainsKey(key));
                    Space();
                    Expect(':');
                    obj.Add(key, Value(depth + 1));
                    Space();
                }
                while (Take(','));
                Expect('}');
                return obj;
            }
            if (Take('['))
            {
                var items = new List<object>();
                Space();
                if (Take(']'))
                {
                    return items;
                }
                do
                {
                    items.Add(Value(depth + 1));
                    Space();
                }
                while (Take(','));
                Expect(']');
                return items;
            }
            switch (source[index])
            {
                case '"': return ReadString();
                case 't': return Literal("true", true);
                case 'f': return Literal("false", false);
                case 'n': return Literal("null", null);
                default: return Number();
            }
        }

        private object Literal(string token, object value)
        {
            foreach (char c in token)
            {
                Expect(c);
            }
            return value;
        }

        /// <summary>按 JSON 语法扫描再转换，避免运行时接受前导零或非有限数。</summary>
        /// <exception cref="FormatException">数值不完整或溢出。</exception>
        private double Number()
        {
            int start = index;
            Take('-');
            if (!Take('0'))
            {
                Digits();
            }
            if (Take('.'))
            {
                Digits();
            }
            if (Take('e') || Take('E'))
            {
                if (!Take('+'))
                {
                    Take('-');
                }
                Digits();
            }
            Require(double.TryParse(
                source.Substring(start, index - start),
                NumberStyles.Float,
                CultureInfo.InvariantCulture,
                out double number));
            Require(!double.IsInfinity(number) && !double.IsNaN(number));
            return number;
        }

        private void Digits()
        {
            int start = index;
            while (index < source.Length && source[index] >= '0' && source[index] <= '9')
            {
                index++;
            }
            Require(index != start);
        }

        /// <summary>解码后检查 UTF-16 代理对，防止孤立代理项进入文件名。</summary>
        /// <exception cref="FormatException">控制字符未转义、代理项不完整或字符串未闭合。</exception>
        private string ReadString()
        {
            Expect('"');
            var result = new StringBuilder();
            bool high = false;
            while (index < source.Length && source[index] != '"')
            {
                char c = source[index++];
                Require(c >= ' ');
                if (c == '\\')
                {
                    c = Escape();
                }
                Require(high == char.IsLowSurrogate(c));
                high = char.IsHighSurrogate(c);
                result.Append(c);
            }
            Expect('"');
            Require(!high);
            return result.ToString();
        }

        private char Escape()
        {
            if (Take('u'))
            {
                Require(source.Length - index >= HexDigits);
                int value = 0;
                for (int i = 0; i < HexDigits; i++)
                {
                    int digit = HexAlphabet.IndexOf(char.ToLowerInvariant(source[index++]));
                    Require(digit >= 0);
                    value = value * HexAlphabet.Length + digit;
                }
                return (char)value;
            }
            Require(index < source.Length);
            int at = Escapes.IndexOf(source[index++]);
            Require(at >= 0);
            return Decoded[at];
        }
    }
}
