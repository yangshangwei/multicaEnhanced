package llm

import (
	"context"
	"errors"
	"strings"
	"time"
)

var (
	// ErrFirstTokenTimeout is returned when a streaming completion produces no
	// content delta before StreamTimeouts.FirstToken elapses.
	ErrFirstTokenTimeout = errors.New("llm: upstream first-token timeout")
	// ErrStreamIdleTimeout is returned when an active streaming completion stops
	// producing content deltas for longer than StreamTimeouts.Idle.
	ErrStreamIdleTimeout = errors.New("llm: upstream stream idle timeout")
)

// StreamTimeouts configures optional per-phase deadlines for GenerateJSONStream.
// Zero values leave the corresponding phase unbounded (falling back to the
// caller context or defaultRequestTimeout for Total).
type StreamTimeouts struct {
	FirstToken time.Duration
	Idle       time.Duration
	Total      time.Duration
}

type streamTimeoutsKey struct{}

// WithStreamTimeouts attaches per-phase streaming deadlines to ctx.
// Other Client callers that do not use this helper keep their existing timeout
// behavior unchanged.
func WithStreamTimeouts(ctx context.Context, timeouts StreamTimeouts) context.Context {
	return context.WithValue(ctx, streamTimeoutsKey{}, timeouts)
}

func streamTimeoutsFromContext(ctx context.Context) StreamTimeouts {
	if ctx == nil {
		return StreamTimeouts{}
	}
	if timeouts, ok := ctx.Value(streamTimeoutsKey{}).(StreamTimeouts); ok {
		return timeouts
	}
	return StreamTimeouts{}
}

// GenerateJSONStream is GenerateJSON's streaming sibling. onDelta receives raw
// JSON fragments, not parsed fields, and may return an error to stop generation
// (for example when a caller's response-size limit is reached). The assembled
// result is usable only when this method returns without an error. Callers own
// JSON/schema validation. No stream is restarted after content has been seen.
func (c *Client) GenerateJSONStream(ctx context.Context, model, systemPrompt, userPrompt string, temperature float64, maxCompletionTokens int64, onDelta func(string) error) (string, error) {
	if !c.Enabled() {
		return "", ErrNotConfigured
	}
	params := c.jsonCompletionParams(model, systemPrompt, userPrompt, temperature, maxCompletionTokens)
	timeouts := streamTimeoutsFromContext(ctx)
	var cancel context.CancelFunc
	if timeouts.Total > 0 {
		ctx, cancel = context.WithTimeout(ctx, timeouts.Total)
	} else {
		ctx, cancel = withDefaultTimeout(ctx)
	}
	defer cancel()
	for compatibilityRetries := 0; ; compatibilityRetries++ {
		attemptCtx, attemptCancel := context.WithCancelCause(ctx)
		activityCh := make(chan struct{}, 1)
		stopWatchdog := startStreamWatchdog(attemptCtx, attemptCancel, timeouts, activityCh)

		stream, err := c.ChatStream(attemptCtx, params)
		if err != nil {
			stopWatchdog()
			attemptCancel(nil)
			return "", err
		}
		var content strings.Builder
		finish := ""
		for stream.Next() {
			chunk := stream.Current()
			for _, choice := range chunk.Choices {
				if choice.Index != 0 {
					continue
				}
				if delta := choice.Delta.Content; delta != "" {
					select {
					case activityCh <- struct{}{}:
					default:
					}
					if onDelta != nil {
						if err := onDelta(delta); err != nil {
							stopWatchdog()
							_ = stream.Close()
							attemptCancel(nil)
							return "", err
						}
					}
					content.WriteString(delta)
				}
				if choice.FinishReason != "" {
					finish = choice.FinishReason
				}
			}
		}
		err = stream.Err()
		closeErr := stream.Close()
		stopWatchdog()
		cause := context.Cause(attemptCtx)
		attemptCancel(nil)
		if err == nil {
			err = closeErr
		}
		if errors.Is(cause, ErrFirstTokenTimeout) || errors.Is(cause, ErrStreamIdleTimeout) {
			return "", cause
		}
		if err != nil {
			if content.Len() == 0 && compatibilityRetries < 2 && negotiateJSONParameters(&params, err) {
				continue
			}
			return "", err
		}
		if finish != "stop" {
			return "", errors.New("llm: upstream stream ended without a complete JSON response")
		}
		if strings.TrimSpace(content.String()) == "" {
			return "", errors.New("llm: upstream returned empty JSON content")
		}
		return content.String(), nil
	}
}

func startStreamWatchdog(ctx context.Context, cancel context.CancelCauseFunc, timeouts StreamTimeouts, activityCh <-chan struct{}) func() {
	if timeouts.FirstToken <= 0 && timeouts.Idle <= 0 {
		return func() {}
	}
	done := make(chan struct{})
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		var timer *time.Timer
		var timerC <-chan time.Time
		seenContent := false
		arm := func(d time.Duration) {
			if timer != nil {
				if !timer.Stop() {
					select {
					case <-timer.C:
					default:
					}
				}
			}
			if d > 0 {
				timer = time.NewTimer(d)
				timerC = timer.C
			} else {
				timer = nil
				timerC = nil
			}
		}
		defer func() {
			if timer != nil {
				timer.Stop()
			}
		}()
		arm(timeouts.FirstToken)
		for {
			select {
			case <-done:
				return
			case <-ctx.Done():
				return
			case <-activityCh:
				seenContent = true
				arm(timeouts.Idle)
			case <-timerC:
				if seenContent {
					cancel(ErrStreamIdleTimeout)
				} else {
					cancel(ErrFirstTokenTimeout)
				}
				return
			}
		}
	}()
	return func() {
		select {
		case <-done:
		default:
			close(done)
		}
		<-finished
	}
}
