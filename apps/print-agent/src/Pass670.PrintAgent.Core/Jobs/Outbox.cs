using System.Text.Json;
using Pass670.PrintAgent.State;

namespace Pass670.PrintAgent.Jobs;

public sealed record OutboxItem(string Event, string PayloadJson, DateTimeOffset QueuedAt);

/// <summary>
/// Durable queue of terminal job reports (COMPLETED / FAILED). A card that was printed must be
/// booked even if the network drops right after the printer finishes: the report is written to disk
/// first, sent, and only removed once the server acknowledged it. The server treats repeats as no-ops.
/// </summary>
public sealed class Outbox(AgentStateStore store)
{
    private readonly object _gate = new();
    private string Path => System.IO.Path.Combine(store.Directory, "outbox.json");

    public IReadOnlyList<OutboxItem> Items()
    {
        lock (_gate) return Load();
    }

    public void Add(string eventName, string payloadJson, DateTimeOffset now)
    {
        lock (_gate)
        {
            var items = Load();
            items.Add(new OutboxItem(eventName, payloadJson, now));
            store.Write(Path, items);
        }
    }

    public void Remove(OutboxItem item)
    {
        lock (_gate)
        {
            var items = Load();
            items.RemoveAll(i => i.Event == item.Event && i.PayloadJson == item.PayloadJson);
            store.Write(Path, items);
        }
    }

    private List<OutboxItem> Load() => store.Read<List<OutboxItem>>(Path) ?? [];
}
