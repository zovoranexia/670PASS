using System.Reflection;
using Microsoft.Extensions.Logging;
using Pass670.PrintAgent.Printing;

namespace Pass670.PrintAgent.Windows;

/// <summary>Finds an <see cref="IVendorSdk"/> in <c>Pass670.PrintAgent.Vendor.*.dll</c> files next to the executable.</summary>
public static class VendorSdkLoader
{
    public static IVendorSdk? Load(string vendor, string directory, ILogger logger)
    {
        if (!Directory.Exists(directory)) return null;
        foreach (var file in Directory.EnumerateFiles(directory, "Pass670.PrintAgent.Vendor.*.dll"))
        {
            try
            {
                var assembly = Assembly.LoadFrom(file);
                foreach (var type in assembly.GetExportedTypes().Where(t => t is { IsAbstract: false, IsInterface: false } && typeof(IVendorSdk).IsAssignableFrom(t)))
                {
                    if (Activator.CreateInstance(type) is IVendorSdk sdk && string.Equals(sdk.Vendor, vendor, StringComparison.OrdinalIgnoreCase))
                    {
                        logger.LogInformation("Loaded {Vendor} SDK adapter from {File}", vendor, Path.GetFileName(file));
                        return sdk;
                    }
                }
            }
            catch (Exception ex) when (ex is BadImageFormatException or FileLoadException or ReflectionTypeLoadException or MissingMethodException)
            {
                logger.LogWarning("Ignoring vendor adapter {File}: {Message}", Path.GetFileName(file), ex.Message);
            }
        }

        logger.LogInformation("No {Vendor} SDK adapter installed; UV panel and in-printer encoding are unavailable", vendor);
        return null;
    }
}
