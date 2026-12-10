import { execFileSync } from "node:child_process";

export function writeVideoFixture(
	path: string,
	draw = "drawbox=x=55:y=90:w=55:h=45:color=white:t=fill",
) {
	execFileSync("ffmpeg", [
		"-v",
		"error",
		"-f",
		"lavfi",
		"-i",
		"color=c=black:s=180x320:r=10:d=1",
		"-vf",
		draw,
		"-c:v",
		"mpeg4",
		"-threads",
		"1",
		path,
	]);
	return path;
}
