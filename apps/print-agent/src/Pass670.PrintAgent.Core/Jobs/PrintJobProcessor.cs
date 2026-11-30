using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Threading.Channels;
using Microsoft.Extensions.Logging;
using Pass670.PrintAgent.Printing;
using Pass670.PrintAgent.Protocol;

namespace Pass670.PrintAgent.Jobs;

/// <summary>How the processor tells the server what happened (the runtime implements it over Socket.IO + outbox).</summary>
public interface IJobReporter
{
    /// <summary>Returns false when the server says the job is no longer wanted (cancelled).</summary>
    Task<bool> ReportStartedAsync(Guid jobId, CancellationToken ct);

    Task ReportCompletedAsync(PrintJobCompleted completed, CancellationToken ct);

    Task ReportFailedAsync(PrintJobFailed failed, CancellationToken ct);
}

public sealed record JobSnapshot(Guid JobId, string CardSerialNo, string Stage);

/// <summary>
/// Runs dispatched jobs one at a time (a card printer is a single physical resource):
/// download → verify → print → read chip → report. Card artwork exists only in memory and is
/// zeroed in a <c>finally</c> block whatever happens.
/// </summary>
public sealed class PrintJobProcessor(
    ICardPrinterDriver driver,
    IRfidReader? rfid,
    IAssetDownloader downloader,
    IJobReporter reporter,
    ILogger<PrintJobProcessor> logger,
    TimeProvider? time = null)
{
    private readonly TimeProvider _time = time ?? TimeProvider.System;
    private readonly Channel<PrintJobDispatched> _queue = Channel.CreateUnbounded<PrintJobDispatched>();
    private readonly ConcurrentDictionary<Guid, JobState> _jobs = new();

    internal sealed class JobState(PrintJobDispatched job)
    {
        public PrintJobDispatched Job { get; } = job;

        public CancellationTokenSource Cancel { get; } = new();

        public volatile string Stage = "queued";
    }

    /// <summary>Jobs the agent currently holds (reported in AGENT_HELLO so the server can spot lost ones).</summary>
    public IReadOnlyList<Guid> ActiveJobIds => [.. _jobs.Keys];

    public IReadOnlyList<JobSnapshot> Snapshot() =>
        [.. _jobs.Values.Select(s => new JobSnapshot(s.Job.JobId, s.Job.CardSerialNo, s.Stage))];

    public int Pending => _jobs.Count;

    /// <summary>Accepts a job; a repeated dispatch (server re-send after reconnect) is ignored.</summary>
    public bool Enqueue(PrintJobDispatched job)
    {
        var state = new JobState(job);
        if (!_jobs.TryAdd(job.JobId, state)) return false;
        _queue.Writer.TryWrite(job);
        return true;
    }

    public void Cancel(Guid jobId)
    {
        if (_jobs.TryGetValue(jobId, out var state)) state.Cancel.Cancel();
    }

    public async Task RunAsync(CancellationToken stopping)
    {
        try
        {
            await foreach (var job in _queue.Reader.ReadAllAsync(stopping).ConfigureAwait(false))
            {
                if (!_jobs.TryGetValue(job.JobId, out var state)) continue;
                try
                {
                    await ProcessAsync(state, stopping).ConfigureAwait(false);
                }
                finally
                {
                    _jobs.TryRemove(job.JobId, out _);
                    state.Cancel.Dispose();
                }
            }
        }
        catch (OperationCanceledException) when (stopping.IsCancellationRequested)
        {
            // service stopping: unfinished jobs are re-sent by the server when we reconnect
        }
    }

    internal async Task ProcessAsync(JobState state, CancellationToken stopping)
    {
        var job = state.Job;
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(stopping, state.Cancel.Token);
        var ct = linked.Token;
        byte[]? front = null, back = null, uv = null;
        try
        {
            if (state.Cancel.IsCancellationRequested) return;
            if (job.ExpiresAt <= _time.GetUtcNow())
            {
                await FailAsync(job, "LINK_EXPIRED", "The download links expired before the job started; asking for a fresh copy.", true, stopping).ConfigureAwait(false);
                return;
            }

            state.Stage = "starting";
            if (!await reporter.ReportStartedAsync(job.JobId, ct).ConfigureAwait(false))
            {
                logger.LogInformation("Job {Job} ({Serial}) was cancelled on the server; skipping", job.JobId, job.CardSerialNo);
                return;
            }

            state.Stage = "downloading";
            front = await downloader.DownloadAsync(job.FrontUrl, job.FrontSha256, ct).ConfigureAwait(false);
            if (job.Duplex && job.BackUrl is not null)
                back = await downloader.DownloadAsync(job.BackUrl, job.BackSha256, ct).ConfigureAwait(false);
            if (job.UvUrl is not null)
                uv = await downloader.DownloadAsync(job.UvUrl, null, ct).ConfigureAwait(false);

            state.Stage = "checking printer";
            var status = await driver.GetStatusAsync(ct).ConfigureAwait(false);
            if (!status.Ready)
                throw new PrinterException("PRINTER_NOT_READY", status.Message ?? "The printer is not ready.");

            state.Stage = "printing";
            var result = await driver.PrintAsync(
                new PrintRequest(job.CardSerialNo, front, back, uv, job.Duplex && back is not null, job.EncodeRfid), ct)
                .ConfigureAwait(false);

            // From here on the card physically exists: never fail the job, only report what we know.
            var uid = result.RfidUid;
            if (job.EncodeRfid && uid is null && rfid is not null)
            {
                state.Stage = "reading chip";
                try
                {
                    uid = await rfid.ReadUidAsync(ct).ConfigureAwait(false);
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    logger.LogWarning(ex, "Card {Serial} printed but its chip UID could not be read", job.CardSerialNo);
                }
            }

            if (job.EncodeRfid && uid is null)
                logger.LogWarning("Card {Serial} printed without a chip UID — record it in the Backoffice", job.CardSerialNo);

            state.Stage = "reporting";
            await reporter.ReportCompletedAsync(new PrintJobCompleted(job.JobId, uid, 1, _time.GetUtcNow()), stopping).ConfigureAwait(false);
            logger.LogInformation("Printed {Serial} (job {Job})", job.CardSerialNo, job.JobId);
        }
        catch (OperationCanceledException) when (state.Cancel.IsCancellationRequested)
        {
            logger.LogInformation("Job {Job} cancelled", job.JobId);
        }
        catch (OperationCanceledException) when (stopping.IsCancellationRequested)
        {
            throw;
        }
        catch (PrinterException ex)
        {
            await FailAsync(job, ex.Code, ex.Message, ex.Retryable, stopping).ConfigureAwait(false);
        }
        catch (AssetDownloadException ex)
        {
            await FailAsync(job, ex.Code, ex.Message, ex.Retryable, stopping).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            logger.LogError(ex, "Unexpected error while printing job {Job}", job.JobId);
            await FailAsync(job, "PRINT_ERROR", ex.Message, true, stopping).ConfigureAwait(false);
        }
        finally
        {
            Wipe(front);
            Wipe(back);
            Wipe(uv);
        }
    }

    private Task FailAsync(PrintJobDispatched job, string code, string message, bool retryable, CancellationToken ct)
    {
        logger.LogWarning("Job {Job} ({Serial}) failed: {Code} {Message}", job.JobId, job.CardSerialNo, code, message);
        var trimmed = message.Length > 900 ? message[..900] : message;
        return reporter.ReportFailedAsync(new PrintJobFailed(job.JobId, code, trimmed, retryable, _time.GetUtcNow()), ct);
    }

    private static void Wipe(byte[]? data)
    {
        if (data is not null) CryptographicOperations.ZeroMemory(data);
    }
}
