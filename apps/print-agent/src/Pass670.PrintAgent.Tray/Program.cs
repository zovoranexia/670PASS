using System.Security.Principal;

namespace Pass670.PrintAgent.Tray;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        // One tray icon per interactive session.
        using var mutex = new Mutex(initiallyOwned: true, @"Local\670PASS.PrintAgent.Tray", out var first);
        if (!first) return;

        ApplicationConfiguration.Initialize();
        Application.Run(new TrayApplicationContext(IsElevated()));
    }

    private static bool IsElevated()
    {
        using var identity = WindowsIdentity.GetCurrent();
        return new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
    }
}
