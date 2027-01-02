package daemon

import (
	"context"
	"path/filepath"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	resourceKernel32   = windows.NewLazySystemDLL("kernel32.dll")
	getSystemTimes     = resourceKernel32.NewProc("GetSystemTimes")
	globalMemoryStatus = resourceKernel32.NewProc("GlobalMemoryStatusEx")
)

func newResourceSampler() *resourceSampler {
	return &resourceSampler{read: readWindowsResources, now: time.Now}
}

// Keep per-platform reads behind local consent and a managed heartbeat offer.
// Failure to read one gauge must not discard the remaining measurements.
func readWindowsResources(ctx context.Context, root string) resourceCounters {
	c := resourceCounters{at: time.Now(), cpu: windowsCPUTimes()}
	// MEMORYSTATUSEX, including the fields that follow the physical gauges.
	var mem struct {
		length, load uint32
		total, free  uint64
		unused       [5]uint64
	}
	mem.length = uint32(unsafe.Sizeof(mem))
	if globalMemoryStatus.Find() == nil {
		if ok, _, _ := globalMemoryStatus.Call(uintptr(unsafe.Pointer(&mem))); ok != 0 {
			c.memoryTotal, c.memoryAvailable = mem.total, mem.free
		}
	}
	if ctx.Err() == nil {
		c.network = windowsInterfaceCounters()
	}
	if ctx.Err() == nil {
		c.diskAvailable = windowsLocalSpace(root)
	}
	return c
}

func windowsCPUTimes() *cpuTimes {
	// GetSystemTimes is limited to one processor group on larger hosts.
	if n := windows.GetActiveProcessorCount(windows.ALL_PROCESSOR_GROUPS); n == 0 || n > 64 || getSystemTimes.Find() != nil {
		return nil
	}
	var c cpuTimes
	ok, _, _ := getSystemTimes.Call(uintptr(unsafe.Pointer(&c.idle)), uintptr(unsafe.Pointer(&c.kernel)), uintptr(unsafe.Pointer(&c.user)))
	if ok == 0 {
		return nil
	}
	return &c
}

func windowsLocalSpace(root string) *uint64 {
	drive := filepath.VolumeName(root)
	if len(drive) != 2 || drive[1] != ':' || !filepath.IsAbs(root) {
		return nil
	}
	letter, err := windows.UTF16PtrFromString(drive + "\\")
	if err != nil || windows.GetDriveType(letter) != windows.DRIVE_FIXED {
		return nil
	}
	path, err := windows.UTF16PtrFromString(root)
	if err != nil {
		return nil
	}
	attrs, err := windows.GetFileAttributes(path)
	if err != nil || attrs&windows.FILE_ATTRIBUTE_DIRECTORY == 0 {
		return nil
	}
	// Directory mount points may reside on a different volume.
	var volume [windows.MAX_PATH + 1]uint16
	if err := windows.GetVolumePathName(path, &volume[0], uint32(len(volume))); err != nil || windows.GetDriveType(&volume[0]) != windows.DRIVE_FIXED {
		return nil
	}
	var available uint64
	if err := windows.GetDiskFreeSpaceEx(&volume[0], &available, nil, nil); err != nil {
		return nil
	}
	return &available
}

func windowsInterfaceCounters() map[uint64]interfaceBytes {
	var table *windows.MibIfTable2
	if err := windows.GetIfTable2Ex(windows.MibIfTableNormal, &table); err != nil || table == nil {
		return nil
	}
	defer windows.FreeMibTable(unsafe.Pointer(table))
	const hardwareInterface = 1 // MIB_IF_ROW2.InterfaceAndOperStatusFlags.HardwareInterface
	result := make(map[uint64]interfaceBytes)
	rows := unsafe.Slice(&table.Table[0], table.NumEntries)
	for i := range rows {
		row := &rows[i]
		if row.InterfaceAndOperStatusFlags&hardwareInterface == 0 ||
			row.OperStatus != windows.IfOperStatusUp || row.Type == windows.IF_TYPE_SOFTWARE_LOOPBACK {
			continue
		}
		result[row.InterfaceLuid] = interfaceBytes{row.InOctets, row.OutOctets}
	}
	return result
}
