import { randomUUID } from 'crypto';

type JobStatus = 'pending' | 'running' | 'completed' | 'failed';

interface Job {
  id: string;
  status: JobStatus;
  fn: () => Promise<void>;
  error?: string;
}

const jobs = new Map<string, Job>();
let processing = false;

async function processNext(): Promise<void> {
  if (processing) return;

  const pending = Array.from(jobs.values()).find((j) => j.status === 'pending');
  if (!pending) return;

  processing = true;
  pending.status = 'running';

  try {
    await pending.fn();
    pending.status = 'completed';
  } catch (err) {
    pending.status = 'failed';
    pending.error = err instanceof Error ? err.message : String(err);
  } finally {
    processing = false;
    // Process next job in queue
    void processNext();
  }
}

export function enqueue(jobFn: () => Promise<void>): string {
  const id = randomUUID();
  const job: Job = { id, status: 'pending', fn: jobFn };
  jobs.set(id, job);

  void processNext();

  return id;
}

export function getStatus(jobId: string): JobStatus | undefined {
  return jobs.get(jobId)?.status;
}

export function getJobError(jobId: string): string | undefined {
  return jobs.get(jobId)?.error;
}

export function clearCompleted(): void {
  for (const [id, job] of jobs) {
    if (job.status === 'completed' || job.status === 'failed') {
      jobs.delete(id);
    }
  }
}
