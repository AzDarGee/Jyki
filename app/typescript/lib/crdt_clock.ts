// Hybrid Logical Clock (HLC) & Per-Field LWW-Element-Map CRDT Helpers
// Format: "<13_digit_wall_ms>-<4_digit_hex_counter>-<node_id>"

export type HlcTimestamp = string;

export type FieldWatermarkMap = Record<string, HlcTimestamp>;

export type PlainObject = Record<string, unknown>;

export interface ParsedHlc {
    wallMs: number;
    counter: number;
    nodeId: string;
    raw: string;
    beats: number;
}

export interface StateJsonb {
    hlc?: FieldWatermarkMap;
    tombstone?: boolean;
    last_actor?: string;
    last_hlc?: HlcTimestamp;
    [key: string]: unknown;
}

export interface CrdtEntity {
    state_jsonb?: StateJsonb;
    [key: string]: unknown;
}

export class HybridLogicalClock {
    public readonly nodeId: string;
    public lastWallMs: number;
    public counter: number;
    public beats: number;

    constructor(nodeId?: string | null, initialHlc: HlcTimestamp | null = null) {
        this.nodeId = String(nodeId || "node_client")
            .replace(/[^a-zA-Z0-9_]/g, "_")
            .slice(0, 32);
        this.lastWallMs = 0;
        this.counter = 0;
        this.beats = 64;

        if (initialHlc) {
            this.receive(initialHlc);
        }
    }

    public now(wallMs: number = Date.now()): HlcTimestamp {
        const nowInt = Math.floor(wallMs);
        if (nowInt > this.lastWallMs) {
            this.lastWallMs = nowInt;
            this.counter = 0;
        } else {
            this.counter = Math.min(0xffff, this.counter + 1);
        }
        return HybridLogicalClock.format(this.lastWallMs, this.counter, this.nodeId);
    }

    public receive(
        remoteHlcString: HlcTimestamp | null | undefined,
        wallMs: number = Date.now()
    ): HlcTimestamp {
        const remote = HybridLogicalClock.parse(remoteHlcString);
        if (!remote) return this.now(wallMs);

        const nowInt = Math.floor(wallMs);
        const maxWall = Math.max(nowInt, this.lastWallMs, remote.wallMs);

        if (maxWall === this.lastWallMs && maxWall === remote.wallMs) {
            this.counter = Math.min(0xffff, Math.max(this.counter, remote.counter) + 1);
        } else if (maxWall === this.lastWallMs) {
            this.counter = Math.min(0xffff, this.counter + 1);
        } else if (maxWall === remote.wallMs) {
            this.counter = Math.min(0xffff, remote.counter + 1);
        } else {
            this.counter = 0;
        }

        this.lastWallMs = maxWall;
        return HybridLogicalClock.format(this.lastWallMs, this.counter, this.nodeId);
    }

    public static format(
        wallMs: number,
        counter: number,
        nodeId: string
    ): HlcTimestamp {
        const w = String(Math.max(0, Math.floor(wallMs))).padStart(13, "0");
        const c = Math.max(0, Math.min(0xffff, Math.floor(counter)))
            .toString(16)
            .padStart(4, "0");
        return `${w}-${c}-${nodeId}`;
    }

    public static parse(hlcString: unknown): ParsedHlc | null {
        if (!hlcString || typeof hlcString !== "string") return null;
        const trimmed = hlcString.trim();
        const parts = trimmed.split("-");
        if (parts.length < 2) return null;

        const wallMs = parseInt(parts[0], 10);
        const counter = parseInt(parts[1], 16);
        if (Number.isNaN(wallMs) || Number.isNaN(counter)) return null;

        return {
            wallMs,
            counter,
            nodeId: parts.slice(2).join("-") || "server",
            raw: trimmed,
        };
    }

    public static compare(
        hlcA?: HlcTimestamp | null,
        hlcB?: HlcTimestamp | null
    ): number {
        if (!hlcA && !hlcB) return 0;
        if (!hlcB) return 1;
        if (!hlcA) return -1;

        const a = HybridLogicalClock.parse(hlcA);
        const b = HybridLogicalClock.parse(hlcB);
        if (!a || !b) {
            return String(hlcA).localeCompare(String(hlcB));
        }

        if (a.wallMs !== b.wallMs) return a.wallMs > b.wallMs ? 1 : -1;
        if (a.counter !== b.counter) return a.counter > b.counter ? 1 : -1;
        if (a.nodeId === b.nodeId) return 0;
        return a.nodeId > b.nodeId ? 1 : -1;
    }

    public static shouldApplyField(
        stateJsonb: StateJsonb | null | undefined,
        field: string,
        incomingHlc: HlcTimestamp
    ): boolean {
        const existingHlc = stateJsonb?.hlc?.[field];
        return HybridLogicalClock.compare(incomingHlc, existingHlc) > 0;
    }

    public static recordFieldWatermark(
        entity: CrdtEntity | null | undefined,
        field: string,
        incomingHlc: HlcTimestamp,
        actor: string = "peer"
    ): void {
        if (!entity) return;
        if (!entity.state_jsonb || typeof entity.state_jsonb !== "object") {
            entity.state_jsonb = {};
        }
        if (!entity.state_jsonb.hlc || typeof entity.state_jsonb.hlc !== "object") {
            entity.state_jsonb.hlc = {};
        }
        entity.state_jsonb.hlc[field] = incomingHlc;
        entity.state_jsonb.tombstone = false;
        entity.state_jsonb.last_actor = actor;
        entity.state_jsonb.last_hlc = incomingHlc;
    }

    public static isPlainObject(val: unknown): val is PlainObject {
        return Boolean(val) && typeof val === "object" && !Array.isArray(val);
    }

    public static recordJsonbWatermarks(
        entity: CrdtEntity | null | undefined,
        fieldName: string,
        outgoingObj: unknown,
        hlc: HlcTimestamp | null | undefined,
        actor: string = "local",
        depth: number = 0
    ): void {
        if (!entity || !HybridLogicalClock.isPlainObject(outgoingObj) || !hlc) return;

        const walk = (obj: PlainObject, prefix: string, curDepth: number): void => {
            Object.entries(obj).forEach(([k, v]) => {
                const path = `${prefix}.${k}`;
                if (
                    HybridLogicalClock.isPlainObject(v) &&
                    curDepth < 4 &&
                    Object.keys(v).length > 0
                ) {
                    walk(v, path, curDepth + 1);
                } else {
                    HybridLogicalClock.recordFieldWatermark(entity, path, hlc, actor);
                }
            });
        };

        walk(outgoingObj, fieldName, depth);
    }

    public static mergeJsonbField(
        entity: CrdtEntity | null | undefined,
        fieldName: string,
        incomingObj: unknown,
        incomingHlc: HlcTimestamp,
        actor: string = "peer"
    ): PlainObject {
        if (!entity || !HybridLogicalClock.isPlainObject(incomingObj)) return {};

        const rootTarget: PlainObject = HybridLogicalClock.isPlainObject(
            entity[fieldName]
        )
            ? entity[fieldName]
            : (entity[fieldName] = {});

        const walkMerge = (
            target: PlainObject,
            incoming: PlainObject,
            prefix: string,
            depth: number
        ): PlainObject => {
            const accepted: PlainObject = {};

            Object.entries(incoming).forEach(([k, v]) => {
                const path = `${prefix}.${k}`;
                if (
                    HybridLogicalClock.isPlainObject(v) &&
                    depth < 4 &&
                    Object.keys(v).length > 0
                ) {
                    const nextTarget: PlainObject = HybridLogicalClock.isPlainObject(
                        target[k]
                    )
                        ? target[k]
                        : (target[k] = {});

                    const sub = walkMerge(nextTarget, v, path, depth + 1);
                    if (Object.keys(sub).length > 0) {
                        accepted[k] = sub;
                    }
                } else if (
                    HybridLogicalClock.shouldApplyField(
                        entity.state_jsonb,
                        path,
                        incomingHlc
                    )
                ) {
                    target[k] = v;
                    HybridLogicalClock.recordFieldWatermark(
                        entity,
                        path,
                        incomingHlc,
                        actor
                    );
                    accepted[k] = v;
                }
            });

            return accepted;
        };

        return walkMerge(rootTarget, incomingObj, fieldName, 0);
    }

    public static randomUuid(): string {
        if (
            typeof crypto !== "undefined" &&
            typeof crypto.randomUUID === "function"
        ) {
            return crypto.randomUUID();
        }
        return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
            const r = (Math.random() * 16) | 0;
            const v = c === "x" ? r : (r & 0x3) | 0x8;
            return v.toString(16);
        });
    }
}
