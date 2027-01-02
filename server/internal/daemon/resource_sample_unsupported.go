//go:build !windows || !amd64

package daemon

func newResourceSampler() *resourceSampler {
	return nil
}
