// Hermetic synthetic Source 2 Deadlock `.dem` fixtures for unit and Playwright E2E tests.
// Contains zero player names, account IDs, or game assets.

/**
 * 64-byte pre-6712 Deadlock `.dem` (`flake.nix` service test fixture: `/srv/citadel_v6683/game/citadel`),
 * refused by `mapcro-replay` / `mapcro-replay-wasm` as `old_map`.
 */
export const OLD_MAP_DEMO_B64 = "UEJERU1TMgAAAAAAAAAAAAEAJAoBeDIfL3Nydi9jaXRhZGVsX3Y2NjgzL2dhbWUvY2l0YWRlbAAAAA==";

/**
 * 436-byte valid standard 6v6 (`m_eGameMode = 1`) Deadlock `.dem` (`crates/replay-wasm`
 * `minimal_match_demo(1, false)`): build 6839, `tick_interval = 1.0`, `CCitadelGameRulesProxy` +
 * two `CCitadelPlayerController`s (Amber + Sapphire, no names), `duration_s = 2`.
 */
const MINIMAL_6V6_DEMO_HEX =
  "504244454d533200000000000000000001002a0a07504244454d5332321f2f7372762f6369746164656c5f76363833392f67616d652f6369746164656c0400ce010acb01c9010a060800180018010a060801180218031216434369746164656c47616d6552756c657350726f78791218434369746164656c506c61796572436f6e74726f6c6c6572120c6d5f7047616d6552756c6573120b6d5f6547616d654d6f646512116d5f666c47616d65537461727454696d65120a6d5f695465616d4e756d12126d5f506c6179657244617461476c6f62616c12096d5f6e4865726f49441205696e7433321207666c6f617433321a060808100348021a060809100448021a04080810051a0608081007480605006c0a3208001216434369746164656c47616d6552756c657350726f78791a16434369746164656c47616d6552756c657350726f78790a3608011218434369746164656c506c61796572436f6e74726f6c6c65721a18434369746164656c506c61796572436f6e74726f6c6c657208002b1a299814b4010000fe5cf30131a083012800000009000000fe0016000040040280070000900101001800000300000701021a000702021a00000300";

function encodeVarint(value: number): number[] {
  const out: number[] = [];
  let v = value >>> 0;
  for (;;) {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    out.push(b);
    if (v === 0) return out;
  }
}

export function oldMapDemoBytes(): Uint8Array<ArrayBuffer> {
  const bin = Buffer.from(OLD_MAP_DEMO_B64, "base64");
  const out = new Uint8Array(bin.byteLength);
  out.set(bin);
  return out;
}

export function minimal6v6DemoBytes(): Uint8Array<ArrayBuffer> {
  const bin = Buffer.from(MINIMAL_6V6_DEMO_HEX, "hex");
  const out = new Uint8Array(bin.byteLength);
  out.set(bin);
  return out;
}

/**
 * Valid standard 6v6 `.dem` padded before `DEM_Stop` with inert `DEM_CustomData` (`cmd = 15`)
 * frames so `StreamParser` genuinely streams across multiple 1 MiB `FileReaderSync` slices.
 */
export function multiChunk6v6DemoBytes(paddingBlocks = 4, blockBytes = 600 * 1024): Uint8Array<ArrayBuffer> {
  const base = minimal6v6DemoBytes();
  const prefix = base.subarray(0, base.byteLength - 3); // before trailing `00 03 00` (DEM_Stop @ tick 3)
  const stop = base.subarray(base.byteLength - 3);
  const header = new Uint8Array([...encodeVarint(15), ...encodeVarint(2), ...encodeVarint(blockBytes)]);
  const perBlock = header.byteLength + blockBytes;
  const out = new Uint8Array(prefix.byteLength + paddingBlocks * perBlock + stop.byteLength);
  out.set(prefix, 0);
  let pos = prefix.byteLength;
  for (let i = 0; i < paddingBlocks; i++) {
    out.set(header, pos);
    pos += header.byteLength;
    pos += blockBytes; // zero-filled payload
  }
  out.set(stop, pos);
  return out;
}
