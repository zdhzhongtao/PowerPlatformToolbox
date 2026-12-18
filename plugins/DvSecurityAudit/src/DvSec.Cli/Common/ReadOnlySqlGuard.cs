using System.Text;
using System.Text.RegularExpressions;

namespace DvSec.Cli.Common;

/// <summary>
/// 只读 SQL 校验（CLI 与 Web 共用）：
/// 1) 剥离单引号字符串字面量、双引号/方括号/反引号标识符及注释（-- 与 /* ... */）；
/// 2) 仅允许单条以 SELECT 或 WITH 开头的语句；
/// 3) 拒绝任意写/DDL/管理关键字与多语句分号。
/// </summary>
public static partial class ReadOnlySqlGuard
{
    private static readonly Regex LeadingReadKeyword = LeadingReadRegex();
    private static readonly Regex ForbiddenKeywords = ForbiddenKeywordsRegex();

    public static void Validate(string? sql)
    {
        if (string.IsNullOrWhiteSpace(sql))
            throw new UsageException("SQL 不能为空。");

        var stripped = StripCommentsAndLiterals(sql);
        var trimmed = stripped.Trim();

        if (trimmed.Length == 0)
            throw new UsageException("SQL 不能为空。");

        if (!LeadingReadKeyword.IsMatch(trimmed))
            throw new UsageException("只允许 SELECT / WITH 查询。");

        // 允许末尾带单个分号；剥离后若仍有分号说明是多语句
        var body = trimmed.EndsWith(';') ? trimmed[..^1].TrimEnd() : trimmed;
        if (body.Contains(';'))
            throw new UsageException("一次只能执行一条语句。");

        var forbidden = ForbiddenKeywords.Match(body);
        if (forbidden.Success)
            throw new UsageException($"只读查询不允许包含关键字：{forbidden.Value.ToUpperInvariant()}");
    }

    public static bool IsReadOnly(string? sql)
    {
        try
        {
            Validate(sql);
            return true;
        }
        catch (UsageException)
        {
            return false;
        }
    }

    /// <summary>
    /// 扫描原始 SQL：注释替换为空格，字符串字面量替换为 ''，引号标识符替换为 id，
    /// 避免字面量里的分号或关键字误判，同时防止用注释绕过首词检查。
    /// </summary>
    private static string StripCommentsAndLiterals(string sql)
    {
        var sb = new StringBuilder(sql.Length);
        var i = 0;

        while (i < sql.Length)
        {
            var ch = sql[i];

            // 行注释 -- ...
            if (ch == '-' && i + 1 < sql.Length && sql[i + 1] == '-')
            {
                i += 2;
                while (i < sql.Length && sql[i] != '\n')
                    i++;
                sb.Append(' ');
                continue;
            }

            // 块注释 /* ... */
            if (ch == '/' && i + 1 < sql.Length && sql[i + 1] == '*')
            {
                i += 2;
                var closed = false;
                while (i + 1 < sql.Length)
                {
                    if (sql[i] == '*' && sql[i + 1] == '/')
                    {
                        i += 2;
                        closed = true;
                        break;
                    }
                    i++;
                }

                if (!closed)
                    throw new UsageException("SQL 存在未闭合的块注释（/* ... */）。");

                sb.Append(' ');
                continue;
            }

            // 单引号字符串字面量 '...'（内部 '' 转义）
            if (ch == '\'')
            {
                i++;
                var closed = false;
                while (i < sql.Length)
                {
                    if (sql[i] == '\'')
                    {
                        if (i + 1 < sql.Length && sql[i + 1] == '\'')
                        {
                            i += 2;
                            continue;
                        }
                        i++;
                        closed = true;
                        break;
                    }
                    i++;
                }

                if (!closed)
                    throw new UsageException("SQL 存在未闭合的字符串引号。");

                sb.Append(" '' ");
                continue;
            }

            // 双引号标识符 "..."（内部 "" 转义）
            if (ch == '"')
            {
                i++;
                var closed = false;
                while (i < sql.Length)
                {
                    if (sql[i] == '"')
                    {
                        if (i + 1 < sql.Length && sql[i + 1] == '"')
                        {
                            i += 2;
                            continue;
                        }
                        i++;
                        closed = true;
                        break;
                    }
                    i++;
                }

                if (!closed)
                    throw new UsageException("SQL 存在未闭合的双引号标识符。");

                sb.Append(" _id_ ");
                continue;
            }

            // 反引号标识符 `...`
            if (ch == '`')
            {
                i++;
                var closed = false;
                while (i < sql.Length)
                {
                    if (sql[i] == '`')
                    {
                        if (i + 1 < sql.Length && sql[i + 1] == '`')
                        {
                            i += 2;
                            continue;
                        }
                        i++;
                        closed = true;
                        break;
                    }
                    i++;
                }

                if (!closed)
                    throw new UsageException("SQL 存在未闭合的反引号标识符。");

                sb.Append(" _id_ ");
                continue;
            }

            // 方括号标识符 [...]
            if (ch == '[')
            {
                i++;
                var closed = false;
                while (i < sql.Length)
                {
                    if (sql[i] == ']')
                    {
                        i++;
                        closed = true;
                        break;
                    }
                    i++;
                }

                if (!closed)
                    throw new UsageException("SQL 存在未闭合的方括号标识符。");

                sb.Append(" _id_ ");
                continue;
            }

            sb.Append(ch);
            i++;
        }

        return sb.ToString();
    }

    [GeneratedRegex(@"^(?:SELECT|WITH)(?=$|[^A-Za-z0-9_])", RegexOptions.IgnoreCase)]
    private static partial Regex LeadingReadRegex();

    [GeneratedRegex(@"\b(?:INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|ATTACH|DETACH|PRAGMA|VACUUM|REPLACE|REINDEX)\b", RegexOptions.IgnoreCase)]
    private static partial Regex ForbiddenKeywordsRegex();
}
