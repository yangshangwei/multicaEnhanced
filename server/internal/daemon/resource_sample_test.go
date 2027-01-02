package daemon

import (
	"encoding/json"
	"math"
	"testing"
	"time"
)

func TestResourceSampleCounters(t *testing.T) {
	base := resourceCounters{
		at:      time.Unix(1800000000, 0),
		cpu:     &cpuTimes{idle: 100, kernel: 200, user: 300},
		network: map[uint64]interfaceBytes{1: {1000, 20}, 2: {1000, 50}},
	}
	now := resourceCounters{
		at:          base.at.Add(time.Minute),
		cpu:         &cpuTimes{idle: 130, kernel: 250, user: 370},
		network:     map[uint64]interfaceBytes{1: {1300, 20}, 2: {1900, 50}},
		memoryTotal: 1000, memoryAvailable: 750, diskAvailable: new(uint64),
	}
	got := now.sample(base)
	if *got.CPUBusyRatio != 0.75 || *got.MemoryUsedRatio != 0.25 || *got.DiskAvailableBytes != 0 ||
		*got.NetworkRXBytesPerSecond != 20 || *got.NetworkTXBytesPerSecond != 0 {
		t.Fatal("raw counters did not produce the expected rates and gauges")
	}
	first := now.sample(resourceCounters{})
	if first.CPUBusyRatio != nil || first.NetworkRXBytesPerSecond != nil || first.NetworkTXBytesPerSecond != nil || *first.DiskAvailableBytes != 0 || *first.MemoryUsedRatio != 0.25 {
		t.Fatal("first observation must have gauges only")
	}
	body, err := json.Marshal(first)
	if err != nil || string(body) != `{"version":1,"minute":0,"binding_epoch":"","cpu_busy_ratio":null,"memory_used_ratio":0.25,"disk_available_bytes":0,"network_rx_bytes_per_second":null,"network_tx_bytes_per_second":null}` {
		t.Fatalf("unexpected resource fields: %s (%v)", body, err)
	}
	for _, interval := range []time.Duration{0, -time.Second, 2*time.Minute + time.Nanosecond} {
		bad := now
		bad.at = base.at.Add(interval)
		got := bad.sample(base)
		if got.CPUBusyRatio != nil || got.NetworkRXBytesPerSecond != nil || *got.MemoryUsedRatio != 0.25 {
			t.Errorf("bad interval %s produced rates or lost unrelated values", interval)
		}
	}
	for _, cpu := range []cpuTimes{{100, 200, 300}, {99, 205, 310}, {160, 210, 302}, {100, math.MaxUint64, math.MaxUint64}} {
		bad := now
		bad.cpu = &cpu
		if bad.sample(base).CPUBusyRatio != nil {
			t.Errorf("invalid CPU delta accepted: %+v", cpu)
		}
	}
	for _, tc := range []struct {
		idle  uint64
		ratio float64
	}{{100, 1}, {150, 0}} {
		now.cpu = &cpuTimes{tc.idle, 250, 300}
		if *now.sample(base).CPUBusyRatio != tc.ratio {
			t.Errorf("expected measured CPU ratio %v", tc.ratio)
		}
	}
	for _, counters := range []map[uint64]interfaceBytes{
		nil, {1: {1001, 30}}, {1: {1001, 30}, 3: {1100, 70}},
		{1: {999, 30}, 2: {1100, 70}}, {1: {math.MaxUint64, 30}, 2: {math.MaxUint64, 70}},
	} {
		now.network = counters
		got := now.sample(base)
		if got.NetworkRXBytesPerSecond != nil || got.NetworkTXBytesPerSecond != nil || got.CPUBusyRatio == nil {
			t.Error("invalid interface change, reset or overflow handled incorrectly")
		}
	}
	overflow := uint64(1 << 53)
	now.memoryAvailable, now.diskAvailable = 1001, &overflow
	if got := now.sample(base); got.MemoryUsedRatio != nil || got.DiskAvailableBytes != nil {
		t.Fatal("invalid gauge accepted")
	}
}
