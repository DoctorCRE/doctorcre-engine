export type SystemJobStatus = "healthy" | "failing" | "overdue";

export type SystemJob = {
	job_name: string;
	label: string;
	source: "engine_cron" | "mac_job";
	owner_slug: string | null;
	status: SystemJobStatus;
	last_run_at: string;
	last_ok_at: string | null;
	last_failed_at: string | null;
	consecutive_failures: number;
	last_failure_kind: string | null;
	commit_sha: string | null;
	expected_interval_minutes: number | null;
	alert_open: boolean;
};

export type SystemJobs = { checked_at: string; jobs: SystemJob[] };
