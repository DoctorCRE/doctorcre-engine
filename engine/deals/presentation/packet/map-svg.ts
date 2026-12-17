import type {
	TourCoordinate,
	TourMapBounds,
	TourMapManifest,
	TourMapPin,
} from "../../../../shared/tours.ts";
import { h, type MarkupChild, type MarkupNode } from "./markup.ts";
import type { PacketBasemap, PacketBrand, PacketStop } from "./model.ts";

const OVERVIEW_WIDTH = 680;
const OVERVIEW_HEIGHT = 250;
const LOCATOR_WIDTH = 280;
const LOCATOR_HEIGHT = 152;
const DATA_IMAGE = /^data:image\/(?:png|jpeg);base64,/;

type PlacedPin = {
	pin: TourMapPin;
	anchorX: number;
	anchorY: number;
	x: number;
	y: number;
};

function projectPoint(
	point: TourCoordinate,
	bounds: TourMapBounds,
	width: number,
	height: number,
	padX: number,
	padY: number,
): { x: number; y: number } {
	const lonSpan = Math.max(bounds.east - bounds.west, 1e-6);
	const latSpan = Math.max(bounds.north - bounds.south, 1e-6);
	const x = padX + ((point[0] - bounds.west) / lonSpan) * (width - padX * 2);
	const y =
		height - padY - ((point[1] - bounds.south) / latSpan) * (height - padY * 2);
	return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) };
}

function placePinsWithoutOverlap(
	pins: readonly TourMapPin[],
	bounds: TourMapBounds,
	width: number,
	height: number,
	padX: number,
	padY: number,
	radius: number,
): PlacedPin[] {
	const minDist = radius * 2.35;
	const placed: PlacedPin[] = [];
	for (const pin of pins) {
		if (pin.destination_state !== "reviewed" || !pin.point) continue;
		const anchor = projectPoint(pin.point, bounds, width, height, padX, padY);
		let x = anchor.x;
		let y = anchor.y;
		for (let ring = 0; ring < 24; ring++) {
			const collides = placed.some(
				(other) => Math.hypot(other.x - x, other.y - y) < minDist,
			);
			if (!collides) break;
			const angle = (ring * Math.PI) / 4;
			const step = minDist * (1 + Math.floor(ring / 8) * 0.75);
			x = Math.min(
				width - padX,
				Math.max(padX, anchor.x + Math.cos(angle) * step),
			);
			y = Math.min(
				height - padY,
				Math.max(padY, anchor.y + Math.sin(angle) * step),
			);
		}
		placed.push({
			pin,
			anchorX: anchor.x,
			anchorY: anchor.y,
			x: Number(x.toFixed(1)),
			y: Number(y.toFixed(1)),
		});
	}
	return placed;
}

function buildRoutePath(
	geometry: readonly TourCoordinate[],
	bounds: TourMapBounds,
	width: number,
	height: number,
	padX: number,
	padY: number,
): string {
	return geometry
		.map((point, index) => {
			const { x, y } = projectPoint(point, bounds, width, height, padX, padY);
			return `${index === 0 ? "M" : "L"}${x} ${y}`;
		})
		.join(" ");
}

function gridNodes(width: number, height: number): MarkupNode[] {
	const nodes: MarkupNode[] = [];
	for (let x = 80; x < width; x += 80) {
		nodes.push(
			h("line", {
				x1: x,
				y1: 0,
				x2: x,
				y2: height,
				stroke: "#dfe6ef",
				"stroke-width": 1,
			}),
		);
	}
	for (let y = 50; y < height; y += 50) {
		nodes.push(
			h("line", {
				x1: 0,
				y1: y,
				x2: width,
				y2: y,
				stroke: "#dfe6ef",
				"stroke-width": 1,
			}),
		);
	}
	return nodes;
}

function basemapNodes(
	basemap: PacketBasemap,
	width: number,
	height: number,
	opacity: number,
): MarkupChild {
	if (basemap.dataUrl && DATA_IMAGE.test(basemap.dataUrl)) {
		return h("image", {
			href: basemap.dataUrl,
			x: 0,
			y: 0,
			width,
			height,
			preserveAspectRatio: "xMidYMid slice",
			opacity,
		});
	}
	return [
		h("rect", { x: 0, y: 0, width, height, fill: "#f4f7fb" }),
		gridNodes(width, height),
	];
}

export function renderOverviewMapSvg(
	manifest: TourMapManifest,
	basemap: PacketBasemap,
	brand: Pick<PacketBrand, "primaryColor" | "accentColor">,
): MarkupNode | null {
	if (manifest.mode === "no_pin_fallback" || !manifest.bounds) return null;
	const bounds = manifest.bounds;
	const padX = 36;
	const padY = 26;
	const placed = placePinsWithoutOverlap(
		manifest.pins,
		bounds,
		OVERVIEW_WIDTH,
		OVERVIEW_HEIGHT,
		padX,
		padY,
		13,
	);
	if (placed.length === 0) return null;

	const geometry = manifest.route_geometry;
	const routePath =
		geometry &&
		geometry.length >= 2 &&
		(manifest.route_status === "road" || manifest.route_status === "manual")
			? buildRoutePath(
					geometry,
					bounds,
					OVERVIEW_WIDTH,
					OVERVIEW_HEIGHT,
					padX,
					padY,
				)
			: null;

	const routeLayer: MarkupChild = routePath
		? [
				h("path", {
					d: routePath,
					fill: "none",
					stroke: "#ffffff",
					"stroke-width": 6,
					"stroke-linecap": "round",
					"stroke-linejoin": "round",
					opacity: 0.85,
				}),
				h("path", {
					d: routePath,
					fill: "none",
					stroke: brand.accentColor,
					"stroke-width": 3.2,
					"stroke-linecap": "round",
					"stroke-linejoin": "round",
				}),
			]
		: null;

	const pinNodes = placed.map(({ pin, anchorX, anchorY, x, y }) => {
		const moved = Math.hypot(x - anchorX, y - anchorY) > 2;
		const stem: MarkupChild = moved
			? [
					h("line", {
						x1: anchorX,
						y1: anchorY,
						x2: x,
						y2: y,
						stroke: brand.primaryColor,
						"stroke-width": 1.5,
						"stroke-dasharray": "3 2",
					}),
					h("circle", {
						cx: anchorX,
						cy: anchorY,
						r: 3.5,
						fill: brand.accentColor,
						stroke: "#ffffff",
						"stroke-width": 1,
					}),
				]
			: null;
		return [
			stem,
			h(
				"g",
				null,
				h("circle", {
					cx: x,
					cy: y,
					r: 13,
					fill: brand.primaryColor,
					stroke: "#ffffff",
					"stroke-width": 2,
				}),
				h(
					"text",
					{
						x,
						y: y + 4.5,
						"text-anchor": "middle",
						fill: "#ffffff",
						"font-size": 11.5,
						"font-weight": 700,
						"font-family": "Inter, sans-serif",
					},
					pin.position,
				),
			),
		];
	});

	return h(
		"svg",
		{
			class: "packet-map-svg",
			viewBox: `0 0 ${OVERVIEW_WIDTH} ${OVERVIEW_HEIGHT}`,
			width: OVERVIEW_WIDTH,
			height: OVERVIEW_HEIGHT,
			xmlns: "http://www.w3.org/2000/svg",
			role: "img",
			"aria-label": "Tour route map",
		},
		h(
			"defs",
			null,
			h(
				"clipPath",
				{ id: "overview-map-clip" },
				h("rect", {
					x: 0,
					y: 0,
					width: OVERVIEW_WIDTH,
					height: OVERVIEW_HEIGHT,
					rx: 6,
				}),
			),
		),
		h(
			"g",
			{ "clip-path": "url(#overview-map-clip)" },
			basemapNodes(basemap, OVERVIEW_WIDTH, OVERVIEW_HEIGHT, 0.88),
			routeLayer,
			pinNodes,
		),
		h("rect", {
			x: 0.5,
			y: 0.5,
			width: OVERVIEW_WIDTH - 1,
			height: OVERVIEW_HEIGHT - 1,
			rx: 6,
			fill: "none",
			stroke: "#cbd5e1",
			"stroke-width": 1,
		}),
	);
}

export function renderStopLocatorSvg(
	stop: PacketStop,
	manifest: TourMapManifest,
	basemap: PacketBasemap,
	brand: Pick<PacketBrand, "primaryColor" | "accentColor">,
): MarkupNode | null {
	if (stop.destinationState !== "reviewed" || !stop.destinationPoint) {
		return null;
	}
	const bounds: TourMapBounds = manifest.bounds ?? {
		west: stop.destinationPoint[0] - 0.015,
		south: stop.destinationPoint[1] - 0.01,
		east: stop.destinationPoint[0] + 0.015,
		north: stop.destinationPoint[1] + 0.01,
	};
	const padX = 24;
	const padY = 20;
	const clipId = `locator-clip-${stop.position}`;
	const routeLayer =
		manifest.route_geometry &&
		manifest.route_geometry.length >= 2 &&
		(manifest.route_status === "road" || manifest.route_status === "manual")
			? h("path", {
					d: buildRoutePath(
						manifest.route_geometry,
						bounds,
						LOCATOR_WIDTH,
						LOCATOR_HEIGHT,
						padX,
						padY,
					),
					fill: "none",
					stroke: brand.primaryColor,
					"stroke-width": 2,
					"stroke-opacity": 0.35,
					"stroke-linecap": "round",
					"stroke-linejoin": "round",
				})
			: null;

	const peerPins = manifest.pins.flatMap((pin) => {
		if (
			pin.stop_id === stop.stopId ||
			pin.destination_state !== "reviewed" ||
			!pin.point
		) {
			return [];
		}
		const { x, y } = projectPoint(
			pin.point,
			bounds,
			LOCATOR_WIDTH,
			LOCATOR_HEIGHT,
			padX,
			padY,
		);
		return [
			h("circle", {
				cx: x,
				cy: y,
				r: 8,
				fill: "#94a3b8",
				stroke: "#ffffff",
				"stroke-width": 1.5,
			}),
			h(
				"text",
				{
					x,
					y: y + 3,
					"text-anchor": "middle",
					fill: "#ffffff",
					"font-size": 8.5,
					"font-weight": 700,
					"font-family": "Inter, sans-serif",
				},
				pin.position,
			),
		];
	});

	const active = projectPoint(
		stop.destinationPoint,
		bounds,
		LOCATOR_WIDTH,
		LOCATOR_HEIGHT,
		padX,
		padY,
	);

	return h(
		"svg",
		{
			class: "packet-locator-svg",
			viewBox: `0 0 ${LOCATOR_WIDTH} ${LOCATOR_HEIGHT}`,
			width: LOCATOR_WIDTH,
			height: LOCATOR_HEIGHT,
			xmlns: "http://www.w3.org/2000/svg",
			role: "img",
			"aria-label": `Stop ${stop.position} location`,
		},
		h(
			"defs",
			null,
			h(
				"clipPath",
				{ id: clipId },
				h("rect", {
					x: 0,
					y: 0,
					width: LOCATOR_WIDTH,
					height: LOCATOR_HEIGHT,
					rx: 5,
				}),
			),
		),
		h(
			"g",
			{ "clip-path": `url(#${clipId})` },
			basemapNodes(basemap, LOCATOR_WIDTH, LOCATOR_HEIGHT, 0.82),
			routeLayer,
			peerPins,
			h("circle", {
				cx: active.x,
				cy: active.y,
				r: 16,
				fill: brand.accentColor,
				"fill-opacity": 0.22,
			}),
			h("circle", {
				cx: active.x,
				cy: active.y,
				r: 11.5,
				fill: brand.accentColor,
				stroke: "#ffffff",
				"stroke-width": 2,
			}),
			h(
				"text",
				{
					x: active.x,
					y: active.y + 4,
					"text-anchor": "middle",
					fill: "#ffffff",
					"font-size": 11,
					"font-weight": 700,
					"font-family": "Inter, sans-serif",
				},
				stop.position,
			),
		),
		h("rect", {
			x: 0.5,
			y: 0.5,
			width: LOCATOR_WIDTH - 1,
			height: LOCATOR_HEIGHT - 1,
			rx: 5,
			fill: "none",
			stroke: "#cbd5e1",
			"stroke-width": 1,
		}),
	);
}
