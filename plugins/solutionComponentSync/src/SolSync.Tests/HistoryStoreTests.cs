using SolSync.Core.Dataverse;
using SolSync.Core.Store;
using Xunit;

namespace SolSync.Tests;

public sealed class HistoryStoreTests
{
    [Fact]
    public void HistoryStore_CapsAtTop5_Deduplicates_SupportsPinDeleteAndPersistence()
    {
        var tempFile = Path.Combine(Path.GetTempPath(), $"solsync-history-{Guid.NewGuid():N}.json");
        try
        {
            var store = new HistoryStore(tempFile);
            var orgA = "https://org-a.crm.dynamics.com";
            var orgB = "https://crm.corp.local/Contoso";
            var t0 = new DateTimeOffset(2026, 1, 1, 10, 0, 0, TimeSpan.Zero);

            // 连续写入 6 个不同的全量包，验证只保留 Top 5
            for (var i = 1; i <= 6; i++)
            {
                var sol = new SolutionInfo(Guid.NewGuid(), $"Full_Sol_{i}", $"全量包 {i}", $"1.0.0.{i}", false, true, t0.AddMinutes(i));
                store.RecordUsage(orgA, sol, [$"Sub_{i}"], t0.AddMinutes(i));
            }

            var topA = store.GetTop(orgA);
            Assert.Equal(5, topA.Count);
            Assert.Equal("Full_Sol_6", topA[0].UniqueName);
            Assert.DoesNotContain(topA, x => x.UniqueName == "Full_Sol_1");

            // 去重更新：忽略大小写复用 Full_Sol_2，应排到最前且 UseCount 递增、记忆来源子包
            store.RecordUsage(
                orgA,
                new SolutionInfo(Guid.NewGuid(), "full_sol_2", "全量包 2 更新", "1.0.1.0", false, true, t0.AddHours(1)),
                ["Sub_A", "Sub_B"],
                t0.AddHours(1));

            topA = store.GetTop(orgA);
            Assert.Equal(5, topA.Count);
            Assert.Equal("Full_Sol_2", topA[0].UniqueName);
            Assert.Equal(2, topA[0].UseCount);
            Assert.Equal(new[] { "Sub_A", "Sub_B" }, topA[0].LastSourceSolutions);

            // 置顶 Full_Sol_4，应排第一且持久化到磁盘
            store.SetPinned(orgA, "Full_Sol_4", true);
            store.RecordUsage(orgB, new SolutionInfo(Guid.NewGuid(), "OP_Full", "OP 全量包", "1.0", false, true, t0), null, t0);

            // 使用新实例从磁盘重新加载验证持久化与环境隔离
            var reloaded = new HistoryStore(tempFile);
            var reloadedA = reloaded.GetTop(orgA);
            Assert.Equal("Full_Sol_4", reloadedA[0].UniqueName);
            Assert.True(reloadedA[0].Pinned);

            var reloadedB = reloaded.GetTop(orgB);
            Assert.Single(reloadedB);
            Assert.Equal("OP_Full", reloadedB[0].UniqueName);

            // 删除 Full_Sol_4
            reloaded.Remove(orgA, "Full_Sol_4");
            var afterDelete = new HistoryStore(tempFile).GetTop(orgA);
            Assert.Equal(4, afterDelete.Count);
            Assert.DoesNotContain(afterDelete, x => x.UniqueName == "Full_Sol_4");
        }
        finally
        {
            if (File.Exists(tempFile)) File.Delete(tempFile);
        }
    }
}
