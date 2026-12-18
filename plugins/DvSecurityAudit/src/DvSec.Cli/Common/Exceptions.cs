namespace DvSec.Cli.Common;

/// <summary>参数/使用错误：不打印堆栈，只打印人话，退出码 2。</summary>
public sealed class UsageException(string message) : Exception(message);

/// <summary>连接阶段失败且已格式化：退出码 3。</summary>
public sealed class ConnectionFailedException(string message, Exception? inner = null)
    : Exception(message, inner);
