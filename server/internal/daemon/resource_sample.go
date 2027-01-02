package daemon

import (
	"math"
	"time"

	"github.com/multica-ai/multica/server/pkg/protocol"
)

const maxSampleInteger = 1<<53 - 1

type cpuTimes struct{ idle, kernel, user uint64 }
type interfaceBytes struct{ rx, tx uint64 }

// These counters never leave the process. Only the aggregate measurements
// below can be serialized as a resource sample.
type resourceCounters struct {
	at                           time.Time
	cpu                          *cpuTimes
	memoryTotal, memoryAvailable uint64
	diskAvailable                *uint64
	network                      map[uint64]interfaceBytes
}

func (c resourceCounters) sample(prev resourceCounters) protocol.InstallationResourceSample {
	sample := protocol.InstallationResourceSample{Version: 1}
	if c.memoryTotal != 0 && c.memoryAvailable <= c.memoryTotal {
		used := float64(c.memoryTotal-c.memoryAvailable) / float64(c.memoryTotal)
		sample.MemoryUsedRatio = &used
	}
	if c.diskAvailable != nil && *c.diskAvailable <= maxSampleInteger {
		available := int64(*c.diskAvailable)
		sample.DiskAvailableBytes = &available
	}
	// Sub uses the monotonic clock. Also discard a long wall-clock jump
	// when that clock was suspended during sleep.
	elapsed := c.at.Sub(prev.at)
	wall := c.at.UTC().Sub(prev.at.UTC())
	if prev.at.IsZero() || elapsed <= 0 || elapsed > 2*time.Minute || wall <= 0 || wall > 2*time.Minute {
		return sample
	}
	sample.CPUBusyRatio = cpuBusyRatio(prev.cpu, c.cpu)
	sample.NetworkRXBytesPerSecond, sample.NetworkTXBytesPerSecond = networkRates(prev.network, c.network, elapsed)
	return sample
}

func cpuBusyRatio(prev, next *cpuTimes) *float64 {
	if prev == nil || next == nil || next.idle < prev.idle || next.kernel < prev.kernel || next.user < prev.user {
		return nil
	}
	// GetSystemTimes includes idle ticks in kernel ticks.
	kernel, idle, user := next.kernel-prev.kernel, next.idle-prev.idle, next.user-prev.user
	if idle > kernel || kernel > math.MaxUint64-user || kernel+user == 0 {
		return nil
	}
	busy := float64(kernel+user-idle) / float64(kernel+user)
	return &busy
}

func networkRates(prev, next map[uint64]interfaceBytes, elapsed time.Duration) (*int64, *int64) {
	if len(prev) == 0 || len(prev) != len(next) {
		return nil, nil
	}
	var rx, tx uint64
	for id, after := range next {
		before, ok := prev[id]
		if !ok || after.rx < before.rx || after.tx < before.tx ||
			math.MaxUint64-rx < after.rx-before.rx || math.MaxUint64-tx < after.tx-before.tx {
			return nil, nil
		}
		rx += after.rx - before.rx
		tx += after.tx - before.tx
	}
	in, out := math.Round(float64(rx)/elapsed.Seconds()), math.Round(float64(tx)/elapsed.Seconds())
	if in > maxSampleInteger || out > maxSampleInteger {
		return nil, nil
	}
	i, o := int64(in), int64(out)
	return &i, &o
}
