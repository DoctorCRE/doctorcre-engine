import { readFile } from "node:fs/promises";
import { crc32, deflateSync } from "node:zlib";
import {
  DEFAULT_PRACTICE_BRAND,
  type PacketBrand,
  type PacketFontFace,
  type PacketImageAsset,
  packetFontFromBytes,
  packetImageFromBytes,
} from "../../../../engine/deals/presentation/packet/model.ts";
import { buildTourPacketProjection } from "../../../../engine/deals/presentation/packet/projection.ts";
import type { Presentation } from "../../../../shared/presentation-wire.ts";
import type { TourItineraryProjection } from "../../../../shared/tours.ts";

function pngChunk(type: string, content: Buffer): Buffer {
  const chunk = Buffer.alloc(12 + content.length);
  chunk.writeUInt32BE(content.length, 0);
  chunk.write(type, 4, "ascii");
  content.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

export function syntheticPng(
  width: number,
  height: number,
  drawPixel: (x: number, y: number) => readonly [number, number, number],
): Buffer {
  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    for (let x = 0; x < width; x++) {
      const [r, g, b] = drawPixel(x, y);
      const offset = y * stride + 1 + x * 3;
      raw[offset] = r;
      raw[offset + 1] = g;
      raw[offset + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

export function syntheticBuildingPhotoPng(): Buffer {
  return syntheticPng(320, 200, (x, y) => {
    if (y < 70) return [214, 232, 248];
    if (y > 168) return [124, 152, 118];
    if (x > 44 && x < 276 && y > 62) {
      const winRow = (y - 78) % 28;
      const winCol = (x - 56) % 34;
      if (y > 78 && y < 156 && winRow < 16 && winCol < 22) {
        return [62, 102, 146];
      }
      return [229, 224, 214];
    }
    return [186, 206, 222];
  });
}

export function syntheticFloorPlanPng(): Buffer {
  return syntheticPng(420, 260, (x, y) => {
    const outer = x >= 20 && x <= 400 && y >= 20 && y <= 240 && (x <= 25 || x >= 395 || y <= 25 || y >= 235);
    const wallVert =
      ((x >= 150 && x <= 154) || (x >= 275 && x <= 279)) && y >= 20 && y <= 240 && !(y >= 115 && y <= 145);
    const wallHoriz = y >= 130 && y <= 134 && x >= 20 && x <= 400 && !(x >= 75 && x <= 105) && !(x >= 325 && x <= 355);
    if (outer || wallVert || wallHoriz) return [24, 44, 78];
    if (x > 25 && x < 150 && y > 25 && y < 130) return [242, 246, 251];
    if (x > 154 && x < 275 && y > 25 && y < 130) return [250, 245, 238];
    return [255, 255, 255];
  });
}

export function syntheticBrandLogoPng(): Buffer {
  return syntheticPng(160, 40, (x, y) => {
    if (x < 36 && y >= 4 && y <= 35) {
      return x > 10 && x < 26 && y > 12 && y < 27 ? [217, 107, 39] : [20, 41, 74];
    }
    if (x >= 46 && x <= 148 && y >= 14 && y <= 25) {
      return [20, 41, 74];
    }
    return [255, 255, 255];
  });
}

export function syntheticBasemapPng(): Buffer {
  return syntheticPng(320, 180, (x, y) => {
    if (Math.abs(y - (40 + x * 0.35)) < 2.2) return [210, 198, 174];
    if (Math.abs(x - 160) < 2.5 || Math.abs(y - 95) < 2) return [224, 218, 206];
    if (x % 40 === 0 || y % 30 === 0) return [236, 239, 243];
    return [246, 248, 250];
  });
}

export async function loadPinnedInterFont(): Promise<PacketFontFace> {
  const bytes = await readFile(new URL("../../../css/fonts/InterVariable.woff2", import.meta.url));
  return packetFontFromBytes({
    family: "Inter",
    weight: "100 900",
    style: "normal",
    format: "woff2",
    bytes,
  });
}

const IDS = {
  doc: "11111111-1111-4111-8111-111111111111",
  cand1: "22222222-2222-4222-8222-222222222201",
  cand2: "22222222-2222-4222-8222-222222222202",
  cand3: "22222222-2222-4222-8222-222222222203",
  stop1: "33333333-3333-4333-8333-333333333301",
  stop2: "33333333-3333-4333-8333-333333333302",
  stop3: "33333333-3333-4333-8333-333333333303",
  photo1: "44444444-4444-4444-8444-444444444401",
  plan1: "44444444-4444-4444-8444-444444444402",
  logo: "44444444-4444-4444-8444-444444444499",
} as const;

export async function buildRichTourPacketFixture() {
  const font = await loadPinnedInterFont();
  const docDigest = "a".repeat(64);
  const logoAsset = packetImageFromBytes({
    id: IDS.logo,
    kind: "logo",
    contentType: "image/png",
    bytes: syntheticBrandLogoPng(),
  });
  const photoAsset = packetImageFromBytes({
    id: IDS.photo1,
    kind: "photo",
    contentType: "image/png",
    bytes: syntheticBuildingPhotoPng(),
  });
  const planAsset = packetImageFromBytes({
    id: IDS.plan1,
    kind: "floor_plan",
    contentType: "image/png",
    bytes: syntheticFloorPlanPng(),
  });
  const basemapBytes = syntheticBasemapPng();
  const basemapDataUrl = `data:image/png;base64,${basemapBytes.toString("base64")}`;

  const brand: PacketBrand = {
    ...DEFAULT_PRACTICE_BRAND,
    name: "Example Practice Advisors",
    disclosure:
      "Prepared exclusively for the named client tour. Verify independent property measurements and municipal approvals prior to execution.",
    logoAssetId: IDS.logo,
    logoDataUrl: logoAsset.dataUrl,
    logoSha256: logoAsset.sha256,
  };

  const presentation: Presentation = {
    brand: { kind: "practice" },
    websiteOrder: [IDS.cand1, IDS.cand2, IDS.cand3],
    candidates: {
      [IDS.cand1]: {
        id: IDS.cand1,
        source: {
          kind: "listing",
          documentId: IDS.doc,
          digest: docDigest,
          page: 2,
          anchor: "row-1",
          provider: "Example Commercial Survey",
          reportDate: "2030-04-12",
        },
        identity: {
          address: {
            street: "100 Example Medical Pavilion and Outpatient Surgery Center Parkway North",
            city: "Austin",
            region: "TX",
            postalCode: "78758",
          },
          suite: "210-B",
        },
        offering: "lease",
        facts: {
          leaseRate: {
            state: "sourced",
            value: {
              amount: [28.5, 31],
              unit: "USD_per_sq_ft",
              period: "year",
              basis: "nnn",
            },
            evidence: [
              {
                kind: "listing",
                documentId: IDS.doc,
                digest: docDigest,
                page: 2,
                anchor: "r1",
                provider: "Example Commercial Survey",
                reportDate: "2030-04-12",
              },
            ],
          },
          offeredArea: {
            state: "sourced",
            value: { amount: 2450, unit: "sq_ft" },
            evidence: [
              {
                kind: "listing",
                documentId: IDS.doc,
                digest: docDigest,
                page: 2,
                anchor: "a1",
                provider: "Example Commercial Survey",
                reportDate: "2030-04-12",
              },
            ],
          },
          leasedArea: {
            state: "sourced",
            value: { amount: 14200, unit: "sq_ft" },
            evidence: [
              {
                kind: "listing",
                documentId: IDS.doc,
                digest: docDigest,
                page: 2,
                anchor: "la1",
                provider: "Example Commercial Survey",
              },
            ],
          },
          operatingExpenses: {
            state: "sourced",
            value: {
              amount: 11.4,
              unit: "USD_per_sq_ft",
              period: "year",
              basis: "nnn",
            },
            evidence: [
              {
                kind: "listing",
                documentId: IDS.doc,
                digest: docDigest,
                page: 3,
                anchor: "op1",
                provider: "Example Commercial Survey",
              },
            ],
          },
          tenantAllowance: {
            state: "sourced",
            value: { amount: 55, unit: "USD_per_sq_ft" },
            evidence: [
              {
                kind: "listing",
                documentId: IDS.doc,
                digest: docDigest,
                page: 3,
                anchor: "ti1",
                provider: "Example Commercial Survey",
              },
            ],
          },
          buildingArea: {
            state: "sourced",
            value: { amount: 18500, unit: "sq_ft" },
            evidence: [
              {
                kind: "research",
                provider: "Example County Appraisal",
                recordKey: "024589",
                field: "building_sf",
                asOf: "2030-01-01",
                retrievedOn: "2030-04-20",
                dataset: "appraisal-2030",
              },
            ],
          },
          landArea: {
            state: "sourced",
            value: { amount: 1.85, unit: "acre" },
            evidence: [
              {
                kind: "research",
                provider: "Texas StratMap",
                recordKey: "024589",
                field: "land_acres",
                retrievedOn: "2030-04-20",
                dataset: "stratmap-2030",
              },
            ],
          },
          yearBuilt: {
            state: "sourced",
            value: 2019,
            evidence: [
              {
                kind: "research",
                provider: "Example County Appraisal",
                recordKey: "024589",
                field: "year_built",
                asOf: "2030-01-01",
                retrievedOn: "2030-04-20",
                dataset: "appraisal-2030",
              },
            ],
          },
          use: {
            state: "sourced",
            value: "Medical Office / Ambulatory Care",
            evidence: [
              {
                kind: "listing",
                documentId: IDS.doc,
                digest: docDigest,
                page: 2,
                anchor: "u1",
                provider: "Example Commercial Survey",
              },
            ],
          },
          parking: {
            state: "sourced",
            value: "4.8 / 1,000 SF surface with patient drop-off canopy",
            evidence: [
              {
                kind: "listing",
                documentId: IDS.doc,
                digest: docDigest,
                page: 2,
                anchor: "p1",
                provider: "Example Commercial Survey",
              },
            ],
          },
          availability: {
            state: "sourced",
            value: "Immediate — second-generation clinical buildout",
            evidence: [
              {
                kind: "partner",
                rowKey: "avail-1",
                attestation: "Confirmed with listing representative",
              },
            ],
          },
          parcelId: {
            state: "sourced",
            value: "0245890101",
            evidence: [
              {
                kind: "research",
                provider: "Texas StratMap",
                recordKey: "0245890101",
                field: "prop_id",
                retrievedOn: "2030-04-20",
                dataset: "stratmap-2030",
              },
            ],
          },
          ownerOfRecord: {
            state: "sourced",
            value: "Example Northgate Holdings LLC",
            evidence: [
              {
                kind: "research",
                provider: "Example County Appraisal",
                recordKey: "0245890101",
                field: "owner_name",
                asOf: "2030-01-01",
                retrievedOn: "2030-04-20",
                dataset: "appraisal-2030",
              },
            ],
          },
          landUse: {
            state: "sourced",
            value: "Commercial Medical Clinic",
            evidence: [
              {
                kind: "research",
                provider: "Example County Appraisal",
                recordKey: "0245890101",
                field: "land_use",
                asOf: "2030-01-01",
                retrievedOn: "2030-04-20",
                dataset: "appraisal-2030",
              },
            ],
          },
          zoning: {
            state: "sourced",
            value: ["GR-MU", "NP"],
            evidence: [
              {
                kind: "research",
                provider: "City of Austin Zoning",
                recordKey: "z-100",
                field: "zoning_ztype",
                retrievedOn: "2030-04-20",
                dataset: "austin-zoning",
              },
            ],
          },
          marketValue: {
            state: "conflict",
            choices: [
              {
                state: "sourced",
                value: { amount: 4_200_000, unit: "USD", taxYear: 2030 },
                evidence: [
                  {
                    kind: "research",
                    provider: "Example County Appraisal",
                    recordKey: "0245890101",
                    field: "market_value",
                    asOf: "2030-01-01",
                    retrievedOn: "2030-04-20",
                    dataset: "appraisal-2030",
                  },
                ],
              },
              {
                state: "sourced",
                value: { amount: 4_450_000, unit: "USD", taxYear: 2030 },
                evidence: [
                  {
                    kind: "listing",
                    documentId: IDS.doc,
                    digest: docDigest,
                    page: 4,
                    anchor: "mv-1",
                    provider: "Example Commercial Survey",
                  },
                ],
              },
            ],
          },
          assessedValue: { state: "unknown", reason: "unavailable" },
          taxableValue: {
            state: "sourced",
            value: { amount: 4_050_000, unit: "USD", taxYear: 2030 },
            evidence: [
              {
                kind: "research",
                provider: "Example County Appraisal",
                recordKey: "0245890101",
                field: "taxable_value",
                asOf: "2030-01-01",
                retrievedOn: "2030-04-20",
                dataset: "appraisal-2030",
              },
            ],
          },
        },
        media: [
          { cropId: IDS.photo1, kind: "photo", approval: "both" },
          { cropId: IDS.plan1, kind: "floor_plan", approval: "tour" },
        ],
      },
      [IDS.cand2]: {
        id: IDS.cand2,
        source: { kind: "partner", rowKey: "c2", attestation: "Broker entry" },
        identity: {
          address: {
            street: "200 Sample Care Plaza",
            city: "Austin",
            region: "TX",
            postalCode: "78757",
          },
        },
        offering: "sale",
        facts: {
          salePrice: {
            state: "sourced",
            value: { amount: 1_850_000, unit: "USD" },
            evidence: [{ kind: "partner", rowKey: "sp-2", attestation: "Listing call" }],
          },
          buildingArea: {
            state: "sourced",
            value: { amount: 5200, unit: "sq_ft" },
            evidence: [{ kind: "partner", rowKey: "ba-2", attestation: "Survey" }],
          },
          zoning: { state: "unknown", reason: "not_reported" },
          assessedValue: { state: "unknown", reason: "unavailable" },
        },
        media: [],
      },
      [IDS.cand3]: {
        id: IDS.cand3,
        source: { kind: "partner", rowKey: "c3", attestation: "Broker entry" },
        identity: {
          address: {
            street: "300 Demo Wellness Way",
            city: "Round Rock",
            region: "TX",
            postalCode: "78664",
          },
          suite: "120",
        },
        offering: "sale_and_lease",
        facts: {
          salePrice: { state: "unknown", reason: "unconfirmed" },
          leaseRate: {
            state: "sourced",
            value: {
              amount: 32,
              unit: "USD_per_sq_ft",
              period: "year",
              basis: "base",
            },
            evidence: [{ kind: "partner", rowKey: "lr-3", attestation: "Broker sheet" }],
          },
          offeredArea: {
            state: "sourced",
            value: { amount: 3100, unit: "sq_ft" },
            evidence: [{ kind: "partner", rowKey: "oa-3", attestation: "Broker sheet" }],
          },
        },
        media: [],
      },
    },
    tour: {
      target: { date: "2030-05-01", timeZone: "America/Chicago" },
      stops: [
        {
          id: IDS.stop1,
          candidateId: IDS.cand1,
          appointmentLocal: "09:00",
          visitMinutes: 30,
          destination: {
            state: "reviewed",
            point: [-97.7431, 30.2672],
            address: "100 Example Medical Pavilion and Outpatient Surgery Center Parkway North, Austin, TX 78758",
            source: { kind: "partner", rowKey: "d1", attestation: "Checked" },
          },
        },
        {
          id: IDS.stop2,
          candidateId: IDS.cand2,
          appointmentLocal: "09:55",
          visitMinutes: 30,
          destination: {
            state: "reviewed",
            point: [-97.731, 30.312],
            address: "200 Sample Care Plaza, Austin, TX 78757",
            source: { kind: "partner", rowKey: "d2", attestation: "Checked" },
          },
        },
        {
          id: IDS.stop3,
          candidateId: IDS.cand3,
          appointmentLocal: "11:00",
          visitMinutes: 30,
          destination: { state: "pending" },
        },
      ],
    },
  };

  const itinerary: TourItineraryProjection = {
    schema_version: 1,
    date: "2030-05-01",
    time_zone: "America/Chicago",
    source_plan: null,
    buffer_minutes: 10,
    can_finalize: true,
    issues: [],
    suggested_order: [1, 2, 3],
    route_binding_key: "fixture-binding-1",
    route_status: "road",
    route_provider: "osrm",
    route_retrieved_at: "2030-05-01T14:00:00.000Z",
    route_map_data_version: "osm-2030-04",
    stops: [
      {
        stop_id: IDS.stop1,
        candidate_id: IDS.cand1,
        property_id: null,
        position: 1,
        label: "100 Example Medical Pavilion and Outpatient Surgery Center Parkway North, Suite 210-B",
        address: "100 Example Medical Pavilion and Outpatient Surgery Center Parkway North, Austin, TX 78758",
        suite: "210-B",
        appointment_local: "09:00",
        scheduled_start_local: "09:00",
        scheduled_end_local: "09:30",
        visit_minutes: 30,
        opens_at: "08:30",
        closes_at: "17:00",
        access_note: "Check in at east lobby security desk; keycard provided by listing agent.",
        destination_state: "reviewed",
        destination_point: [-97.7431, 30.2672],
        directions_url: "https://www.google.com/maps/search/?api=1&query=100+Example+Medical+Pavilion",
        fingerprint: "fp-1",
      },
      {
        stop_id: IDS.stop2,
        candidate_id: IDS.cand2,
        property_id: null,
        position: 2,
        label: "200 Sample Care Plaza",
        address: "200 Sample Care Plaza, Austin, TX 78757",
        suite: null,
        appointment_local: "09:55",
        scheduled_start_local: "09:55",
        scheduled_end_local: "10:25",
        visit_minutes: 30,
        opens_at: null,
        closes_at: null,
        access_note: "Lockbox on north side entrance.",
        destination_state: "reviewed",
        destination_point: [-97.731, 30.312],
        directions_url: "https://www.google.com/maps/search/?api=1&query=200+Sample+Care+Plaza",
        fingerprint: "fp-2",
      },
      {
        stop_id: IDS.stop3,
        candidate_id: IDS.cand3,
        property_id: null,
        position: 3,
        label: "300 Demo Wellness Way, Suite 120",
        address: "300 Demo Wellness Way, Round Rock, TX 78664",
        suite: "120",
        appointment_local: "11:00",
        scheduled_start_local: "11:00",
        scheduled_end_local: "11:30",
        visit_minutes: 30,
        opens_at: null,
        closes_at: null,
        access_note: null,
        destination_state: "pending",
        destination_point: null,
        directions_url: null,
        fingerprint: "fp-3",
      },
    ],
    legs: [
      {
        from_stop_id: IDS.stop1,
        to_stop_id: IDS.stop2,
        from_position: 1,
        to_position: 2,
        status: "road",
        source: "road",
        minutes: 12,
        buffer_minutes: 10,
        distance_meters: 6920,
        duration_seconds: 710,
        label: "12 min driving (4.3 mi · osrm)",
      },
      {
        from_stop_id: IDS.stop2,
        to_stop_id: IDS.stop3,
        from_position: 2,
        to_position: 3,
        status: "missing_coordinates",
        source: "unavailable",
        minutes: null,
        buffer_minutes: 10,
        distance_meters: null,
        duration_seconds: null,
        label: "Travel time unavailable (unverified destination)",
      },
    ],
    map: {
      mode: "mapped",
      bounds: { west: -97.76, south: 30.255, east: -97.715, north: 30.325 },
      pins: [
        {
          stop_id: IDS.stop1,
          candidate_id: IDS.cand1,
          position: 1,
          label: "100 Example Medical Pavilion, Suite 210-B",
          address: "100 Example Medical Pavilion, Austin, TX 78758",
          destination_state: "reviewed",
          point: [-97.7431, 30.2672],
        },
        {
          stop_id: IDS.stop2,
          candidate_id: IDS.cand2,
          position: 2,
          label: "200 Sample Care Plaza",
          address: "200 Sample Care Plaza, Austin, TX 78757",
          destination_state: "reviewed",
          point: [-97.731, 30.312],
        },
        {
          stop_id: IDS.stop3,
          candidate_id: IDS.cand3,
          position: 3,
          label: "300 Demo Wellness Way, Suite 120",
          address: "300 Demo Wellness Way, Round Rock, TX 78664",
          destination_state: "pending",
          point: null,
          reason: "Unverified destination — pin withheld until reviewed",
        },
      ],
      route_geometry: [
        [-97.7431, 30.2672],
        [-97.739, 30.285],
        [-97.735, 30.299],
        [-97.731, 30.312],
      ],
      route_status: "road",
      provider: "osrm",
      retrieved_at: "2030-05-01T14:00:00.000Z",
      map_data_version: "osm-2030-04",
      basemap: {
        kind: "tigerweb_transportation",
        attribution: "U.S. Census Bureau TIGERweb Transportation",
        export_url: null,
      },
    },
    map_sheet: "1. 100 Example Medical Pavilion\n2. 200 Sample Care Plaza",
    client_itinerary: "May 1, 2030 tour",
  };

  const assets = new Map<string, PacketImageAsset>([
    [IDS.photo1, photoAsset],
    [IDS.plan1, planAsset],
  ]);

  return buildTourPacketProjection({
    presentation,
    draftRevision: 5,
    itinerary,
    brand,
    title: "Example Dental Group — Austin Clinic Tour",
    generatedDate: "2030-05-01",
    assets,
    basemap: {
      kind: "tigerweb_transportation",
      attribution: "U.S. Census Bureau TIGERweb Transportation",
      dataUrl: basemapDataUrl,
    },
    fonts: [font],
  });
}

export async function buildMultiPageUnavailableRouteFixture() {
  const font = await loadPinnedInterFont();
  const candidates: Presentation["candidates"] = {};
  const websiteOrder: string[] = [];
  const stops: NonNullable<Presentation["tour"]>["stops"] = [];
  const projectedStops: TourItineraryProjection["stops"][number][] = [];
  const projectedLegs: TourItineraryProjection["legs"][number][] = [];

  for (let index = 0; index < 8; index++) {
    const num = index + 1;
    const cid = `55555555-5555-4555-8555-55555555550${num}`;
    const sid = `66666666-6666-4666-8666-66666666660${num}`;
    const hour = 8 + index;
    const start = `${String(hour).padStart(2, "0")}:30`;
    const end = `${String(hour + 1).padStart(2, "0")}:00`;
    const street = `${num}00 Example Corridor Suite Park`;
    const address = `${street}, Austin, TX 7875${index}`;
    candidates[cid] = {
      id: cid,
      source: { kind: "partner", rowKey: `m-${num}`, attestation: "Broker entry" },
      identity: {
        address: { street, city: "Austin", region: "TX", postalCode: `7875${index}` },
        suite: String(num * 100),
      },
      offering: num % 2 === 0 ? "sale" : "lease",
      facts:
        num % 2 === 0
          ? {
              salePrice: {
                state: "sourced",
                value: { amount: 950_000 + num * 125_000, unit: "USD" },
                evidence: [{ kind: "partner", rowKey: `sp-${num}`, attestation: "Broker" }],
              },
            }
          : {
              leaseRate: {
                state: "sourced",
                value: { amount: 26 + num, unit: "USD_per_sq_ft", period: "year", basis: "nnn" },
                evidence: [{ kind: "partner", rowKey: `lr-${num}`, attestation: "Broker" }],
              },
            },
      media: [],
    };
    websiteOrder.push(cid);
    stops.push({
      id: sid,
      candidateId: cid,
      appointmentLocal: start,
      visitMinutes: 30,
      destination: { state: "pending" },
    });
    projectedStops.push({
      stop_id: sid,
      candidate_id: cid,
      property_id: null,
      position: num,
      label: `${street}, Suite ${num * 100}`,
      address,
      suite: String(num * 100),
      appointment_local: start,
      scheduled_start_local: start,
      scheduled_end_local: end,
      visit_minutes: 30,
      opens_at: null,
      closes_at: null,
      access_note: null,
      destination_state: "pending",
      destination_point: null,
      directions_url: null,
      fingerprint: `fp-m-${num}`,
    });
    if (index > 0) {
      projectedLegs.push({
        from_stop_id: `66666666-6666-4666-8666-66666666660${num - 1}`,
        to_stop_id: sid,
        from_position: num - 1,
        to_position: num,
        status: "provider_unavailable",
        source: "unavailable",
        minutes: null,
        buffer_minutes: 10,
        distance_meters: null,
        duration_seconds: null,
        label: "Road route unavailable",
      });
    }
  }

  const itinerary: TourItineraryProjection = {
    schema_version: 1,
    date: "2030-06-10",
    time_zone: "America/Denver",
    source_plan: null,
    buffer_minutes: 10,
    can_finalize: false,
    issues: [
      {
        kind: "travel",
        from: 1,
        to: 2,
        message: "Confirm driving time between Stop 1 and Stop 2 before finalizing.",
      },
    ],
    suggested_order: [1, 2, 3, 4, 5, 6, 7, 8],
    route_binding_key: "fixture-binding-2",
    route_status: "provider_unavailable",
    route_provider: null,
    route_retrieved_at: null,
    route_map_data_version: null,
    stops: projectedStops,
    legs: projectedLegs,
    map: {
      mode: "no_pin_fallback",
      bounds: null,
      pins: projectedStops.map((stop) => ({
        stop_id: stop.stop_id,
        candidate_id: stop.candidate_id,
        position: stop.position,
        label: stop.label,
        address: stop.address,
        destination_state: "pending",
        point: null,
        reason: "Unverified destination — pin withheld until reviewed",
      })),
      route_geometry: null,
      route_status: "provider_unavailable",
      basemap: {
        kind: "tigerweb_transportation",
        attribution: "U.S. Census Bureau TIGERweb Transportation",
        export_url: null,
      },
    },
    map_sheet: "Unpinned tour",
    client_itinerary: "June 10, 2030 tour",
  };

  return buildTourPacketProjection({
    presentation: {
      brand: { kind: "practice" },
      websiteOrder,
      candidates,
      tour: { target: { date: "2030-06-10", timeZone: "America/Denver" }, stops },
    },
    draftRevision: 2,
    itinerary,
    brand: {
      ...DEFAULT_PRACTICE_BRAND,
      name: "Example Mountain Brokerage",
    },
    title: "Multi-Stop Regional Tour",
    generatedDate: "2030-06-10",
    assets: new Map(),
    fonts: [font],
  });
}
