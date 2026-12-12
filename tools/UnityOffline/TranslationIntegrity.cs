using System.Text.RegularExpressions;

namespace LLMChat.UnityOffline;

public static class TranslationIntegrity
{
    static readonly Regex Markup = new(@"\{[^{}\r\n]+\}|%%|(?<![0-9０-９])%(?:\d+\$)?[-+0 #]*\d*(?:\.\d+)?[sdifouxXeEgGc]|</?[A-Za-z][A-Za-z0-9-]*(?:[ \t=][^>\r\n]*)?/?>|<#[0-9A-Fa-f]{6}(?:[0-9A-Fa-f]{2})?>|\\[nrt]", RegexOptions.Compiled);
    static readonly Regex Glyphs = new(@"[\u0400-\u052f]{2,}[\u19d0-\u19df\u27c0-\u27ef][\u0400-\u05ff\u19d0-\u19df\u27c0-\u27ef]*|([\u0400-\u052f])\1+(?=[\s.!?！？…。、]*[♡♥])", RegexOptions.Compiled);
    public static readonly Regex Tokens = new(Markup + "|" + Glyphs, RegexOptions.Compiled);
    static readonly Regex Style = new(@"^<(/?)(b|i|u|s|color|size|font|material|link|mark|style|sub|sup|#[0-9a-f]{6,8})(?=[\s=>])", RegexOptions.Compiled | RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    static IEnumerable<string> StyledArguments(string[] tokens)
    {
        var tags = new List<(string Name, string Value)>();
        foreach (var token in tokens)
        {
            if (token.StartsWith('{') || token.StartsWith('%') && token != "%%")
            {
                if (tags.Count != 0) yield return token + string.Concat(tags.Select(tag => tag.Value));
                continue;
            }
            var style = Style.Match(token);
            if (!style.Success || token.EndsWith("/>")) continue;
            var name = style.Groups[2].Value.StartsWith('#') ? "color" : style.Groups[2].Value.ToLowerInvariant();
            if (style.Groups[1].Value.Length == 0) tags.Add((name, token));
            else
            {
                var index = tags.FindLastIndex(tag => tag.Name == name);
                if (index >= 0) tags.RemoveAt(index);
            }
        }
    }

    public static string Validate(string source, string translation)
    {
        if (string.IsNullOrWhiteSpace(translation)) return "译文为空";
        if (!Glyphs.Matches(source).Select(m => m.Value).SequenceEqual(Glyphs.Matches(translation).Select(m => m.Value))) return "游戏特殊字形符号发生变化，请重试此条";
        var original = Tokens.Matches(source).Select(m => m.Value).ToArray();
        var translated = Tokens.Matches(translation).Select(m => m.Value).ToArray();
        if (!original.Order().SequenceEqual(translated.Order())) return "占位符、转义或富文本标签发生变化";
        bool Ordered(string value) => value.StartsWith('<') || value.StartsWith('\\') || value.StartsWith('%') && !Regex.IsMatch(value, @"^%\d+\$");
        if (!original.Where(Ordered).SequenceEqual(translated.Where(Ordered))) return "富文本标签嵌套、转义或非定位格式参数的顺序发生变化";
        if (original.Any(token => token.StartsWith('<')) && !StyledArguments(original).Order(StringComparer.Ordinal).SequenceEqual(StyledArguments(translated).Order(StringComparer.Ordinal)))
            return "占位符所在的富文本标签发生变化，请保留参数原有的样式";
        return "";
    }
    public static string Visible(string text) => Markup.Replace(text, "");
}
