// ===========================================================================
// Running the heavy loops in a Web Worker
//
// The worker is built from this page's own <script data-module> tags, so it
// has every function the app has; JOBS lists what it can be asked to run.
// In the Streamlit app the same work ran in a multiprocessing Pool / thread.
// If workers are unavailable, the job runs on the page itself.
// ===========================================================================

/** name -> function(args, progress) that returns a result. Filled in by the modules. */
const JOBS = {};

let worker = null;
let next_job_id = 1;
const jobs_in_flight = new Map(); // id -> { resolve, reject, on_progress }

/** The code the worker runs after loading the modules. */
const WORKER_MAIN = `
self.onmessage = (e) => {
  const { id, name, args } = e.data;
  let last = 0;
  const progress = (...values) => {
    const now = Date.now();
    if (now - last < 100) return;
    last = now;
    self.postMessage({ id, progress: values });
  };
  try {
    const result = JOBS[name](args, progress);
    self.postMessage({ id, result });
  } catch (err) {
    self.postMessage({ id, error: String((err && err.message) || err) });
  }
};`;

function get_worker() {
  if (worker) return worker;
  const sources = [...document.querySelectorAll("script[data-module]")].map((s) => s.textContent);
  if (!sources.length || sources.some((s) => !s.trim())) return null;
  try {
    const blob = new Blob([sources.join("\n;\n"), "\n;\n", WORKER_MAIN], { type: "text/javascript" });
    worker = new Worker(URL.createObjectURL(blob));
  } catch (err) {
    console.warn("Web Worker unavailable, running jobs on the page:", err);
    return null;
  }
  worker.onmessage = (e) => {
    const { id, progress, result, error } = e.data;
    const job = jobs_in_flight.get(id);
    if (!job) return;
    if (progress) { job.on_progress && job.on_progress(...progress); return; }
    jobs_in_flight.delete(id);
    if (error !== undefined) job.reject(new Error(error));
    else job.resolve(result);
  };
  return worker;
}

/**
 * Run JOBS[name](args) in the worker. `on_progress(...values)` receives what
 * the job reports. Resolves with the job's result; a rerun cancels it.
 */
function run_job(name, args, on_progress = null) {
  set_running(true);
  const w = get_worker();
  if (!w) {
    // No worker: run here, after letting the page paint once.
    return wait(new Promise((resolve, reject) => setTimeout(() => {
      try { resolve(JOBS[name](args, on_progress || (() => {}))); } catch (err) { reject(err); }
    }, 30)));
  }
  const id = next_job_id++;
  const done = new Promise((resolve, reject) => jobs_in_flight.set(id, { resolve, reject, on_progress }));
  w.postMessage({ id, name, args });
  return wait(done);
}

/** Stop whatever the worker is doing (a newer run started). */
function cancel_running_jobs() {
  if (!jobs_in_flight.size) return;
  worker.terminate();
  worker = null;
  for (const job of jobs_in_flight.values()) job.reject(new Cancelled());
  jobs_in_flight.clear();
}
