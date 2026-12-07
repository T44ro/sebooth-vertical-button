// Reads DNP printer status (remaining prints) via cspstat64.dll and prints one JSON line.
// Read-only: no print, no setting change. Runs as its own process so a DLL crash cannot take the app down.
// Call order copied from DNP's own firmware tool: GetPrinterPortNum -> SetPrinterFilter(1) -> getters by printer INDEX (0,1,..).
// Passing the raw port value (e.g. 261) instead of the index crashes the DLL.
// Build (x64): C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /platform:x64 /out:DnpStatus.exe DnpStatus.cs
using System;
using System.Runtime.InteropServices;
using System.Text;

static class DnpStatus
{
    [DllImport("cspstat64.dll")] static extern int GetPrinterPortNum(byte[] ports, ref int size);
    [DllImport("cspstat64.dll")] static extern int SetPrinterFilter(int filter);
    [DllImport("cspstat64.dll")] static extern int GetStatus(int index);
    [DllImport("cspstat64.dll")] static extern int GetMediaCounter(int index);
    // Counter includes a margin (DS-RX1: 50, a fresh 700 roll reads 750); printable = media - offset.
    [DllImport("cspstat64.dll")] static extern int GetMediaCountOffset(int index);

    static int Main()
    {
        var buf = new byte[64];
        int size = 20;
        int count = GetPrinterPortNum(buf, ref size);
        if (count > 0) SetPrinterFilter(1);
        var sb = new StringBuilder("[");
        for (int i = 0; i < count && i < 10; i++)
        {
            if (i > 0) sb.Append(',');
            sb.AppendFormat("{{\"index\":{0},\"type\":{1},\"status\":{2},\"media\":{3},\"offset\":{4}}}", i, buf[i * 2], GetStatus(i), GetMediaCounter(i), GetMediaCountOffset(i));
        }
        Console.WriteLine(sb.Append(']').ToString());
        return 0;
    }
}
