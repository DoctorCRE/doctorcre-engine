import { type ExecFileException, execFile } from "node:child_process";
import { constants } from "node:fs";
import {
	access,
	chmod,
	mkdtemp,
	readdir,
	readFile,
	rmdir,
	stat,
	unlink,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import {
	normalizeTranscript,
	type TimedParagraph,
} from "../engine/weekly-call/attribution.ts";
import type { weeklyCallFinish } from "../shared/weekly-call.ts";

const execFileAsync = promisify(execFile);

const MAX_MEDIA_DURATION_MS = 2 * 60 * 60 * 1000;
const PCM_BYTES_PER_SECOND = 16_000 * 2;
const WAV_HEADER_BYTES = 44;

const PREFERRED_MODELS = [
	"ggml-large-v3-turbo.bin",
	"ggml-small.en.bin",
	"ggml-base.en.bin",
	"ggml-medium.en.bin",
	"ggml-small.bin",
	"ggml-base.bin",
	"ggml-tiny.en.bin",
] as const;

export type WeeklyTranscriptionFailure = Extract<
	z.infer<typeof weeklyCallFinish>,
	{ outcome: "failed" }
>["failure"];

export type TranscriptionResult =
	| { ok: true; paragraphs: TimedParagraph[] }
	| { ok: false; failure: WeeklyTranscriptionFailure };

export type ResolvedTranscriptionTools = {
	ffmpeg: string | null;
	whisper: string | null;
	model: string | null;
};

type DecodeMediaFn = (
	inputPath: string,
	outputWavPath: string,
	options: {
		ffmpeg: string;
		signal?: AbortSignal | undefined;
		timeoutMs: number;
	},
) => Promise<{ ok: true } | { ok: false; failure: WeeklyTranscriptionFailure }>;

type RecognizeAudioFn = (
	wavPath: string,
	options: {
		whisper: string;
		model: string;
		signal?: AbortSignal | undefined;
		timeoutMs: number;
	},
) => Promise<TranscriptionResult>;

export type WeeklyTranscriptionOptions = {
	ffmpeg?: string;
	whisper?: string;
	model?: string;
	env?: Record<string, string | undefined>;
	homeDir?: string;
	signal?: AbortSignal;
	timeoutMs?: number;
	decode?: DecodeMediaFn;
	recognize?: RecognizeAudioFn;
	scratchRoot?: string;
};

const whisperJsonSchema = z.object({
	transcription: z.array(
		z.object({
			offsets: z
				.object({
					from: z.number(),
					to: z.number(),
				})
				.optional(),
			text: z.string(),
		}),
	),
});

const unreachable = (error: unknown) =>
	error instanceof Error &&
	"code" in error &&
	(error.code === "ENOENT" ||
		error.code === "ENOTDIR" ||
		error.code === "EACCES");

async function isRegularFile(path: string): Promise<boolean> {
	try {
		return (await stat(path)).isFile();
	} catch (error) {
		if (unreachable(error)) return false;
		throw error;
	}
}

async function isExecutableFile(path: string): Promise<boolean> {
	try {
		if (!(await stat(path)).isFile()) return false;
		await access(path, constants.X_OK);
		return true;
	} catch (error) {
		if (unreachable(error)) return false;
		throw error;
	}
}

async function resolveBinary(
	name: string,
	explicit: string | undefined,
	env: Record<string, string | undefined>,
	useDefaultFallbackDirs: boolean,
): Promise<string | null> {
	if (explicit) {
		return (await isExecutableFile(explicit)) ? explicit : null;
	}
	const searchDirs = (env.PATH ?? "")
		.split(":")
		.filter((dir) => dir.length > 0);
	if (useDefaultFallbackDirs) {
		for (const dir of ["/opt/homebrew/bin", "/usr/local/bin"]) {
			if (!searchDirs.includes(dir)) searchDirs.push(dir);
		}
	}
	for (const dir of searchDirs) {
		const candidate = join(dir, name);
		if (await isExecutableFile(candidate)) return candidate;
	}
	return null;
}

async function resolveModel(
	explicit: string | undefined,
	env: Record<string, string | undefined>,
	homeDir: string,
	useSystemModelDirs: boolean,
): Promise<string | null> {
	const direct = explicit ?? env.WEEKLY_WHISPER_MODEL ?? env.WHISPER_MODEL;
	if (direct) {
		return (await isRegularFile(direct)) ? direct : null;
	}
	const dirs = [join(homeDir, ".cache", "whisper-cpp", "models")];
	if (useSystemModelDirs) {
		dirs.push(
			"/opt/homebrew/share/whisper.cpp",
			"/usr/local/share/whisper.cpp",
		);
	}
	for (const dir of dirs) {
		const model = await modelIn(dir);
		if (model) return model;
	}
	return null;
}

// A preferred model first, then any other ggml model in name order.
async function modelIn(dir: string): Promise<string | null> {
	for (const file of PREFERRED_MODELS) {
		const candidate = join(dir, file);
		if (await isRegularFile(candidate)) return candidate;
	}
	try {
		const entries = (await readdir(dir))
			.filter((entry) => /^ggml-.*\.bin$/.test(entry))
			.sort();
		for (const entry of entries) {
			const candidate = join(dir, entry);
			if (await isRegularFile(candidate)) return candidate;
		}
	} catch (error) {
		if (!unreachable(error)) throw error;
	}
	return null;
}

export async function resolveWeeklyTranscriptionTools(
	options: Pick<
		WeeklyTranscriptionOptions,
		"ffmpeg" | "whisper" | "model" | "env" | "homeDir"
	> = {},
): Promise<ResolvedTranscriptionTools> {
	const env = options.env ?? process.env;
	const homeDir = options.homeDir ?? homedir();
	const useDefaultDirs = options.env === undefined;
	const useSystemModels = options.homeDir === undefined;
	const [ffmpeg, whisper, model] = await Promise.all([
		resolveBinary(
			"ffmpeg",
			options.ffmpeg ?? env.WEEKLY_FFMPEG_BIN,
			env,
			useDefaultDirs,
		),
		resolveBinary(
			"whisper-cli",
			options.whisper ?? env.WEEKLY_WHISPER_BIN,
			env,
			useDefaultDirs,
		),
		resolveModel(options.model, env, homeDir, useSystemModels),
	]);
	return { ffmpeg, whisper, model };
}

function isTimeoutOrAbort(error: unknown, signal?: AbortSignal): boolean {
	if (signal?.aborted) return true;
	if (!(error instanceof Error)) return false;
	const execErr = error as ExecFileException;
	return (
		error.name === "AbortError" ||
		execErr.killed === true ||
		execErr.code === "ETIMEDOUT"
	);
}

function isEnoent(error: unknown): boolean {
	return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function decodeWithFfmpeg(
	inputPath: string,
	outputWavPath: string,
	options: {
		ffmpeg: string;
		signal?: AbortSignal | undefined;
		timeoutMs: number;
	},
): Promise<{ ok: true } | { ok: false; failure: WeeklyTranscriptionFailure }> {
	try {
		await execFileAsync(
			options.ffmpeg,
			[
				"-nostdin",
				"-hide_banner",
				"-loglevel",
				"error",
				"-y",
				"-i",
				inputPath,
				"-vn",
				"-map",
				"0:a:0",
				"-ac",
				"1",
				"-ar",
				"16000",
				"-c:a",
				"pcm_s16le",
				outputWavPath,
			],
			{
				timeout: Math.max(1, Math.floor(options.timeoutMs)),
				signal: options.signal,
				maxBuffer: 1024 * 1024,
			},
		);
	} catch (error) {
		if (isTimeoutOrAbort(error, options.signal)) {
			return { ok: false, failure: "timeout" };
		}
		if (isEnoent(error)) {
			return { ok: false, failure: "model_unavailable" };
		}
		const stderr =
			error instanceof Error &&
			"stderr" in error &&
			typeof error.stderr === "string"
				? error.stderr
				: "";
		if (
			/matches no streams|does not contain any (?:audio )?stream/i.test(stderr)
		) {
			return { ok: false, failure: "missing_audio" };
		}
		return { ok: false, failure: "unsupported_codec" };
	}

	try {
		const info = await stat(outputWavPath);
		if (info.size <= WAV_HEADER_BYTES) {
			return { ok: false, failure: "missing_audio" };
		}
		const durationMs =
			((info.size - WAV_HEADER_BYTES) / PCM_BYTES_PER_SECOND) * 1000;
		if (durationMs > MAX_MEDIA_DURATION_MS) {
			return { ok: false, failure: "unsupported_codec" };
		}
		return { ok: true };
	} catch {
		return { ok: false, failure: "missing_audio" };
	}
}

const nonSpeechPattern =
	/^(?:\[(?:blank_audio|silence|music|applause|laughter|inaudible|no_speech)\]|\((?:silence|music|blank audio)\)|\.+)$/i;

async function recognizeWithWhisper(
	wavPath: string,
	options: {
		whisper: string;
		model: string;
		signal?: AbortSignal | undefined;
		timeoutMs: number;
	},
): Promise<TranscriptionResult> {
	const outPrefix = `${wavPath}.out`;
	const outJson = `${outPrefix}.json`;
	try {
		await execFileAsync(
			options.whisper,
			[
				"-m",
				options.model,
				"-f",
				wavPath,
				"-oj",
				"-of",
				outPrefix,
				"-np",
				"-l",
				"en",
			],
			{
				timeout: Math.max(1, Math.floor(options.timeoutMs)),
				signal: options.signal,
				maxBuffer: 4 * 1024 * 1024,
			},
		);
	} catch (error) {
		if (isTimeoutOrAbort(error, options.signal)) {
			return { ok: false, failure: "timeout" };
		}
		if (isEnoent(error)) {
			return { ok: false, failure: "model_unavailable" };
		}
		return { ok: false, failure: "unsupported_codec" };
	}

	let rawJson: unknown;
	try {
		rawJson = JSON.parse(await readFile(outJson, "utf8"));
	} catch {
		return { ok: false, failure: "unsupported_codec" };
	}
	const parsed = whisperJsonSchema.safeParse(rawJson);
	if (!parsed.success) {
		return { ok: false, failure: "unsupported_codec" };
	}

	const paragraphs: TimedParagraph[] = [];
	for (const item of parsed.data.transcription) {
		const cleaned = normalizeTranscript(item.text).trim();
		if (!cleaned || nonSpeechPattern.test(cleaned)) continue;
		const from = item.offsets?.from;
		const to = item.offsets?.to;
		const time =
			typeof from === "number" &&
			typeof to === "number" &&
			Number.isFinite(from) &&
			Number.isFinite(to) &&
			from >= 0 &&
			to > from
				? { start_ms: Math.floor(from), end_ms: Math.ceil(to) }
				: null;
		paragraphs.push({ text: cleaned, time });
	}
	if (paragraphs.length === 0) {
		return { ok: false, failure: "no_speech" };
	}
	return { ok: true, paragraphs };
}

async function cleanupPrivateDir(dir: string) {
	try {
		for (const entry of await readdir(dir)) {
			await unlink(join(dir, entry)).catch(() => undefined); // Best-effort cleanup: a leftover file holds no more than the expiring source.
		}
		await rmdir(dir).catch(() => undefined); // Best-effort cleanup, as above.
	} catch {
		// Best-effort cleanup: the directory is already gone.
	}
}

export async function transcribeWeeklyMedia(
	inputPath: string,
	options: WeeklyTranscriptionOptions = {},
): Promise<TranscriptionResult> {
	const timeoutMs = options.timeoutMs ?? 1_200_000;
	if (options.signal?.aborted || timeoutMs <= 0) {
		return { ok: false, failure: "timeout" };
	}

	let ffmpeg: string | null;
	let whisper: string | null;
	let model: string | null;
	if (
		options.decode &&
		options.recognize &&
		options.ffmpeg &&
		options.whisper &&
		options.model
	) {
		ffmpeg = options.ffmpeg;
		whisper = options.whisper;
		model = options.model;
	} else {
		const resolved = await resolveWeeklyTranscriptionTools(options);
		ffmpeg = resolved.ffmpeg;
		whisper = resolved.whisper;
		model = resolved.model;
	}
	if (!ffmpeg || !whisper || !model) {
		return { ok: false, failure: "model_unavailable" };
	}

	const decode = options.decode ?? decodeWithFfmpeg;
	const recognize = options.recognize ?? recognizeWithWhisper;
	const workDir = await mkdtemp(
		join(options.scratchRoot ?? tmpdir(), "weekly-transcribe-"),
	);
	await chmod(workDir, 0o700);
	const wavPath = join(workDir, "audio.wav");
	const startedAt = Date.now();
	try {
		const decoded = await decode(inputPath, wavPath, {
			ffmpeg,
			signal: options.signal,
			timeoutMs,
		});
		if (!decoded.ok) return decoded;
		const remaining = timeoutMs - (Date.now() - startedAt);
		if (options.signal?.aborted || remaining <= 0) {
			return { ok: false, failure: "timeout" };
		}
		const recognized = await recognize(wavPath, {
			whisper,
			model,
			signal: options.signal,
			timeoutMs: remaining,
		});
		if (!recognized.ok) return recognized;
		if (recognized.paragraphs.length === 0) {
			return { ok: false, failure: "no_speech" };
		}
		return recognized;
	} finally {
		await cleanupPrivateDir(workDir);
	}
}
