// ===========================================================================
// src/progress.py
// ===========================================================================

const time_time = () => Date.now() / 1000; // time.time()

function format_seconds_left(seconds_left) {
  seconds_left = Math.max(0, Math.trunc(seconds_left));
  const mins = Math.floor(seconds_left / 60), secs = seconds_left % 60;
  if (mins > 0) return `~${mins} min ${secs} s left`;
  return `~${secs} s left`;
}

function update_method_progress(
  status_text,
  progress_bar,
  label,
  fraction,
  seconds_left,
  progress_start = 0.0,
  progress_end = 1.0,
) {
  fraction = Math.min(Math.max(Number(fraction), 0.0), 1.0);
  const scaled_fraction = progress_start + (progress_end - progress_start) * fraction;
  progress_bar.progress(scaled_fraction);
  status_text.info(
    `${label}: **${fmt_pct(fraction, 1)}** complete — ${format_seconds_left(seconds_left)}`
  );
}

function make_estimated_progress_callback(status_text, progress_bar, progress_start, progress_end, label) {
  return (start_time, estimated_seconds) => {
    const elapsed = time_time() - start_time;
    const fraction = estimated_seconds ? Math.min(elapsed / estimated_seconds, 0.95) : 0.95;
    const seconds_left = Math.max(0, estimated_seconds - elapsed);
    update_method_progress(
      status_text,
      progress_bar,
      label,
      fraction,
      seconds_left,
      progress_start,
      progress_end,
    );
  };
}

function make_done_total_progress_callback(status_text, progress_bar, progress_start, progress_end, label) {
  return (done, total, seconds_left) => {
    const fraction = total ? done / total : 1.0;
    update_method_progress(
      status_text,
      progress_bar,
      label,
      fraction,
      seconds_left,
      progress_start,
      progress_end,
    );
  };
}

function make_timed_done_total_progress_callback(status_text, progress_bar, progress_start, progress_end, label) {
  return (done, total, start_time) => {
    const fraction = total ? done / total : 1.0;
    const elapsed = time_time() - start_time;
    const estimated_total = fraction > 0 ? elapsed / fraction : 0;
    const seconds_left = Math.max(0, estimated_total - elapsed);
    update_method_progress(
      status_text,
      progress_bar,
      label,
      fraction,
      seconds_left,
      progress_start,
      progress_end,
    );
  };
}
