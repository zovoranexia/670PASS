using Microsoft.Extensions.Logging.Abstractions;
using Pass670.PrintAgent.Jobs;
using Pass670.PrintAgent.Printing;
using Pass670.PrintAgent.Protocol;

namespace Pass670.PrintAgent.Tests;

public sealed class PrintJobProcessorTests
{
    private static readonly TimeSpan Wait = TimeSpan.FromSeconds(5);

    private sealed record Rig(
        PrintJobProcessor Processor,
        FakeDriver Driver,
        RecordingReporter Reporter,
        FakeDownloader Downloader,
        CancellationTokenSource Stop,
        Task Loop) : IAsyncDisposable
    {
        public async ValueTask DisposeAsync()
        {
            await Stop.CancelAsync();
            try
            {
                await Loop;
            }
            catch (OperationCanceledException)
            {
                // expected
            }

            Stop.Dispose();
        }
    }

    private static Rig Start(FakeDownloader downloader, IRfidReader? rfid = null, TimeProvider? time = null, FakeDriver? driver = null)
    {
        driver ??= new FakeDriver();
        var reporter = new RecordingReporter();
        var processor = new PrintJobProcessor(driver, rfid, downloader, reporter, NullLogger<PrintJobProcessor>.Instance, time);
        var stop = new CancellationTokenSource();
        return new Rig(processor, driver, reporter, downloader, stop, processor.RunAsync(stop.Token));
    }

    [Fact]
    public async Task Prints_the_card_reports_completion_and_wipes_the_artwork()
    {
        var (job, downloader) = Samples.Job(duplex: true, uv: true);
        await using var rig = Start(downloader);
        byte[]? front = null, back = null, uv = null;
        rig.Driver.OnPrint = (request, _) =>
        {
            front = request.Front;
            back = request.Back;
            uv = request.Uv;
            Assert.True(request.Duplex);
            Assert.Contains(request.Front, b => b != 0); // intact while printing
            return Task.FromResult(new PrintResult());
        };

        Assert.True(rig.Processor.Enqueue(job));
        var outcome = await rig.Reporter.Terminal.WaitAsync(Wait);
        SpinWait.SpinUntil(() => rig.Processor.Pending == 0, Wait); // the buffers are wiped after the report

        var done = Assert.IsType<PrintJobCompleted>(outcome);
        Assert.Equal(job.JobId, done.JobId);
        Assert.Equal(1, done.CardsPrinted);
        Assert.Null(done.RfidUid);
        Assert.Equal([job.JobId], rig.Reporter.Started);
        Assert.All(front!, b => Assert.Equal(0, b));
        Assert.All(back!, b => Assert.Equal(0, b));
        Assert.All(uv!, b => Assert.Equal(0, b));
    }

    [Fact]
    public async Task Single_sided_job_does_not_download_the_back()
    {
        var (job, downloader) = Samples.Job(duplex: false);
        await using var rig = Start(downloader);
        rig.Processor.Enqueue(job);
        await rig.Reporter.Terminal.WaitAsync(Wait);

        var request = Assert.Single(rig.Driver.Printed);
        Assert.False(request.Duplex);
        Assert.Null(request.Back);
        Assert.Single(downloader.Requested);
    }

    [Fact]
    public async Task Checksum_mismatch_fails_the_job_and_never_touches_the_printer()
    {
        var (job, downloader) = Samples.Job(frontSha: new string('a', 64));
        await using var rig = Start(downloader);
        rig.Processor.Enqueue(job);
        var failed = Assert.IsType<PrintJobFailed>(await rig.Reporter.Terminal.WaitAsync(Wait));

        Assert.Equal("HASH_MISMATCH", failed.ErrorCode);
        Assert.Empty(rig.Driver.Printed);
    }

    [Fact]
    public async Task Printer_errors_keep_their_code_and_retryability()
    {
        var (job, downloader) = Samples.Job();
        await using var rig = Start(downloader);
        rig.Driver.OnPrint = (_, _) => throw new PrinterException("CARD_JAM", "Card jam in the feeder", retryable: false);
        rig.Processor.Enqueue(job);
        var failed = Assert.IsType<PrintJobFailed>(await rig.Reporter.Terminal.WaitAsync(Wait));

        Assert.Equal("CARD_JAM", failed.ErrorCode);
        Assert.False(failed.Retryable);
        Assert.Contains("jam", failed.ErrorMessage);
    }

    [Fact]
    public async Task Unexpected_exceptions_become_retryable_print_errors()
    {
        var (job, downloader) = Samples.Job();
        await using var rig = Start(downloader);
        rig.Driver.OnPrint = (_, _) => throw new InvalidOperationException("spooler exploded");
        rig.Processor.Enqueue(job);
        var failed = Assert.IsType<PrintJobFailed>(await rig.Reporter.Terminal.WaitAsync(Wait));

        Assert.Equal("PRINT_ERROR", failed.ErrorCode);
        Assert.True(failed.Retryable);
    }

    [Fact]
    public async Task A_printer_that_is_not_ready_fails_before_printing()
    {
        var (job, downloader) = Samples.Job();
        var driver = new FakeDriver { Status = new PrinterStatus(false, "Out of cards") };
        await using var rig = Start(downloader, driver: driver);
        rig.Processor.Enqueue(job);
        var failed = Assert.IsType<PrintJobFailed>(await rig.Reporter.Terminal.WaitAsync(Wait));

        Assert.Equal("PRINTER_NOT_READY", failed.ErrorCode);
        Assert.Equal("Out of cards", failed.ErrorMessage);
        Assert.Empty(driver.Printed);
    }

    [Fact]
    public async Task Missing_download_is_a_retryable_failure()
    {
        var (job, _) = Samples.Job();
        await using var rig = Start(new FakeDownloader()); // serves nothing
        rig.Processor.Enqueue(job);
        var failed = Assert.IsType<PrintJobFailed>(await rig.Reporter.Terminal.WaitAsync(Wait));

        Assert.Equal("DOWNLOAD_FAILED", failed.ErrorCode);
        Assert.True(failed.Retryable);
    }

    [Fact]
    public async Task Expired_links_are_refused_without_downloading()
    {
        var (job, downloader) = Samples.Job(expires: DateTimeOffset.UtcNow.AddMinutes(-1));
        await using var rig = Start(downloader);
        rig.Processor.Enqueue(job);
        var failed = Assert.IsType<PrintJobFailed>(await rig.Reporter.Terminal.WaitAsync(Wait));

        Assert.Equal("LINK_EXPIRED", failed.ErrorCode);
        Assert.True(failed.Retryable);
        Assert.Empty(downloader.Requested);
        Assert.Empty(rig.Reporter.Started);
    }

    [Fact]
    public async Task The_chip_uid_comes_from_the_driver_when_it_encodes_inside_the_printer()
    {
        var (job, downloader) = Samples.Job(rfid: true);
        var reader = new FakeRfid(() => "SHOULD-NOT-BE-USED");
        await using var rig = Start(downloader, reader);
        rig.Driver.OnPrint = (_, _) => Task.FromResult(new PrintResult("04A1B2C3"));
        rig.Processor.Enqueue(job);

        Assert.Equal("04A1B2C3", Assert.IsType<PrintJobCompleted>(await rig.Reporter.Terminal.WaitAsync(Wait)).RfidUid);
    }

    [Fact]
    public async Task The_chip_uid_falls_back_to_the_pcsc_reader()
    {
        var (job, downloader) = Samples.Job(rfid: true);
        await using var rig = Start(downloader, new FakeRfid(() => "04A1B2C3D4E5F6"));
        rig.Processor.Enqueue(job);

        Assert.Equal("04A1B2C3D4E5F6", Assert.IsType<PrintJobCompleted>(await rig.Reporter.Terminal.WaitAsync(Wait)).RfidUid);
    }

    [Fact]
    public async Task An_unreadable_chip_never_fails_a_card_that_was_already_printed()
    {
        var (job, downloader) = Samples.Job(rfid: true);
        await using var rig = Start(downloader, new FakeRfid(() => throw new InvalidOperationException("reader unplugged")));
        rig.Processor.Enqueue(job);

        var done = Assert.IsType<PrintJobCompleted>(await rig.Reporter.Terminal.WaitAsync(Wait));
        Assert.Null(done.RfidUid);
        Assert.Empty(rig.Reporter.Failed);
    }

    [Fact]
    public async Task The_reader_is_not_consulted_when_the_job_does_not_ask_for_a_chip()
    {
        var (job, downloader) = Samples.Job(rfid: false);
        var asked = false;
        await using var rig = Start(downloader, new FakeRfid(() =>
        {
            asked = true;
            return "X";
        }));
        rig.Processor.Enqueue(job);
        await rig.Reporter.Terminal.WaitAsync(Wait);

        Assert.False(asked);
    }

    [Fact]
    public async Task A_repeated_dispatch_of_the_same_job_prints_once()
    {
        var (job, downloader) = Samples.Job();
        var release = new TaskCompletionSource();
        await using var rig = Start(downloader);
        rig.Driver.OnPrint = async (_, _) =>
        {
            await release.Task;
            return new PrintResult();
        };

        Assert.True(rig.Processor.Enqueue(job));
        Assert.False(rig.Processor.Enqueue(job)); // server re-sent it after a reconnect
        Assert.Contains(job.JobId, rig.Processor.ActiveJobIds);
        release.SetResult();
        await rig.Reporter.Terminal.WaitAsync(Wait);

        Assert.Single(rig.Driver.Printed);
    }

    [Fact]
    public async Task Jobs_are_printed_one_at_a_time_in_arrival_order()
    {
        var downloader = new FakeDownloader();
        var jobs = Enumerable.Range(0, 3).Select(_ =>
        {
            var (job, d) = Samples.Job();
            foreach (var (url, bytes) in d.Assets) downloader.Assets[url] = bytes;
            return job;
        }).ToList();
        var reporter = new RecordingReporter();
        var driver = new FakeDriver();
        var running = 0;
        var maxRunning = 0;
        driver.OnPrint = async (_, _) =>
        {
            maxRunning = Math.Max(maxRunning, Interlocked.Increment(ref running));
            await Task.Delay(20);
            Interlocked.Decrement(ref running);
            return new PrintResult();
        };
        var processor = new PrintJobProcessor(driver, null, downloader, reporter, NullLogger<PrintJobProcessor>.Instance);
        using var stop = new CancellationTokenSource();
        var loop = processor.RunAsync(stop.Token);
        foreach (var job in jobs) processor.Enqueue(job);

        SpinWait.SpinUntil(() => reporter.Completed.Count == 3, Wait);
        await stop.CancelAsync();
        await loop;

        Assert.Equal(1, maxRunning);
        Assert.Equal(jobs.Select(j => j.JobId), reporter.Completed.Select(c => c.JobId));
    }

    [Fact]
    public async Task A_job_cancelled_on_the_server_before_it_starts_is_skipped_silently()
    {
        var (job, downloader) = Samples.Job();
        var reporter = new RecordingReporter { AllowStart = false };
        var driver = new FakeDriver();
        var processor = new PrintJobProcessor(driver, null, downloader, reporter, NullLogger<PrintJobProcessor>.Instance);
        using var stop = new CancellationTokenSource();
        var loop = processor.RunAsync(stop.Token);
        processor.Enqueue(job);

        SpinWait.SpinUntil(() => processor.Pending == 0, Wait);
        await stop.CancelAsync();
        await loop;

        Assert.Empty(driver.Printed);
        Assert.Empty(reporter.Completed);
        Assert.Empty(reporter.Failed);
        Assert.Empty(downloader.Requested);
    }

    [Fact]
    public async Task Cancelling_a_job_mid_print_aborts_it_without_a_report()
    {
        var (job, downloader) = Samples.Job();
        var printing = new TaskCompletionSource();
        var reporter = new RecordingReporter();
        var driver = new FakeDriver
        {
            OnPrint = async (_, ct) =>
            {
                printing.SetResult();
                await Task.Delay(Timeout.Infinite, ct);
                return new PrintResult();
            },
        };
        var processor = new PrintJobProcessor(driver, null, downloader, reporter, NullLogger<PrintJobProcessor>.Instance);
        using var stop = new CancellationTokenSource();
        var loop = processor.RunAsync(stop.Token);
        processor.Enqueue(job);
        await printing.Task.WaitAsync(Wait);

        processor.Cancel(job.JobId);
        SpinWait.SpinUntil(() => processor.Pending == 0, Wait);
        await stop.CancelAsync();
        await loop;

        Assert.Empty(reporter.Completed);
        Assert.Empty(reporter.Failed);
    }

    [Fact]
    public async Task Finished_jobs_leave_the_active_list()
    {
        var (job, downloader) = Samples.Job();
        await using var rig = Start(downloader);
        rig.Processor.Enqueue(job);
        await rig.Reporter.Terminal.WaitAsync(Wait);
        SpinWait.SpinUntil(() => rig.Processor.Pending == 0, Wait);

        Assert.Empty(rig.Processor.ActiveJobIds);
        Assert.Empty(rig.Processor.Snapshot());
    }
}
