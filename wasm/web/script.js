import pako from "https://cdn.jsdelivr.net/npm/pako@2.1.0/+esm";
import * as mp from "./multiplayer.js?v=129";

let db = null;
let db_name = "stk_db_v4";
let store_name = "stk_store";
let idbfs_mount = null;

let data_version = 173;

const self_version = new URL(import.meta.url).searchParams.get("v") || "0";
function heal_stale_engine(message) {
  const text = String((message && message.message) || message || "");
  if (!/EM_ASM|out of sync|in sync/i.test(text)) return false;
  const flag = "solrally_engine_reload_" + self_version;
  try {
    if (sessionStorage.getItem(flag)) return false;
    sessionStorage.setItem(flag, "1");
  } catch (e) {
    return false;
  }
  status_text.textContent = "A new version is available - reloading...";
  try { sessionStorage.setItem("solrally_autostart", "1"); } catch (e) {}
  setTimeout(function () { location.reload(); }, 150);
  return true;
}

function launchArgsFromURL() {
  const track = new URLSearchParams(location.search).get("track");
  if (!track) return [];
  return ["-N", "-R", "--track=" + track];
}

let start_button = document.getElementById("start_button");
let status_text = document.getElementById("status_text");
let info_container = document.getElementById("info_container");
let landing_stack = document.getElementById("landing_stack");
let bg_video = document.getElementById("bg_video");
let reset_button = document.getElementById("reset_button");

let syncing_fs = false;
let config = {};

function load_db() {
  if (db) return db;
  return new Promise((resolve, reject) => {
    let request = indexedDB.open(db_name, 1);
    request.onerror = (event) => {
      reject(event);
    };
    request.onsuccess = (event) => {
      db = event.target.result;
      resolve(db);
    };
    request.onupgradeneeded = (event) => {
      let db = event.target.result;
      db.createObjectStore(store_name);
    };
  });
}

function request_async(request) {
  return new Promise((resolve, reject) => {
    request.onerror = (event) => {
      reject(event);
    };
    request.onsuccess = () => {
      resolve(request.result);
    };
  });
}

async function delete_db() {

  let store = await load_store();
  await new Promise((resolve, reject) => {
    let request = store.clear();
    request.onerror = (event) => reject(event);
    request.onsuccess = () => resolve();
  });
}

async function load_store() {
  await load_db();
  let transaction = db.transaction(store_name, "readwrite");
  let store = transaction.objectStore(store_name);
  return store;
}

async function check_db(key) {
  let store = await load_store();
  return await request_async(store.count(key));
}

async function read_db(key) {
  let store = await load_store();
  return await request_async(store.get(key));
}

async function write_db(key, data) {
  let store = await load_store();
  return await request_async(store.put(data, key));
}

async function read_db_chunks(key) {
  let {size, chunk_count} = await read_db(key);
  let offset = 0;
  let array = new Uint8Array(size);

  for (let i = 0; i < chunk_count; i++) {
    let chunk_array = await read_db(key + "." + i);
    array.set(chunk_array, offset);
    offset += chunk_array.length;
  }

  return array;
}

async function write_db_chunks(key, data) {
  let size = data.length;
  let chunk_size = 20_000_000;
  let chunk_count = Math.ceil(size / chunk_size);

  let offset = 0;
  for (let i = 0; i < chunk_count; i++) {
    let chunk_array = data.slice(offset, offset + chunk_size);
    await write_db(key + "." + i, chunk_array);
    offset += chunk_size;
  }

  await write_db(key, {size, chunk_count});
}

async function download_chunks(url) {
  let path = url.split("/");
  let filename = path.pop();
  let base_url = path.join("/");

  status_text.textContent = `Downloading manifest for ${filename}...`;

  let r1 = await fetch(url + ".manifest?t=" + Date.now(), { cache: "no-store" });
  let manifest = (await r1.text()).split("\n");
  let size = parseInt(manifest.shift());
  manifest.pop();

  let offset = 0;
  let chunk = null;
  let array = new Uint8Array(size);
  let chunk_count = manifest.length;
  let current_chunk = 1;

  while (chunk = manifest.shift()) {
    let mb_progress = Math.floor(offset / (1024 ** 2))
    let mb_total = Math.floor(size / (1024 ** 2))
    status_text.textContent = `Downloading ${filename}... (chunk ${current_chunk}/${chunk_count}, ${mb_progress}/${mb_total}MiB)`;

    let r2 = await fetch(base_url + "/" + chunk + "?v=" + data_version);
    if (!r2.ok)
      throw new Error(`Failed to download ${chunk}: HTTP ${r2.status}`);
    let buffer = await r2.arrayBuffer();
    let chunk_array = new Uint8Array(buffer);
    if (offset + chunk_array.length > size)
      throw new Error(`${chunk} overruns the size declared in the manifest`);
    array.set(chunk_array, offset);
    offset += chunk_array.length;
    current_chunk++;
  }

  if (offset !== size)
    throw new Error(`Incomplete download: got ${offset} of ${size} bytes`);

  return array.buffer;
}

async function extract_tar(url, fs_path, use_cache = false) {

  let decompressed;
  let filename = url.split("/").pop();
  console.log("extract_tar: start", filename);
  if (!use_cache || !await check_db(url)) {
    let compressed = await download_chunks(url);
    status_text.textContent = `Decompressing ${filename}...`;
    decompressed = pako.inflate(compressed);
    compressed = null;
    if (use_cache) {
      status_text.textContent = `Saving ${filename} to the cache...`;
      await write_db_chunks(url, decompressed);
    }
  }
  else {
    decompressed = await read_db_chunks(url);
  }
  console.log("extract_tar: decompressed, size =", decompressed.length);

  status_text.textContent = `Extracting ${filename}...`;
  let files = untar(decompressed);
  decompressed = null;
  let dirs = 0, written = 0;
  for (let file of files) {
    let relative_path = file.name.substring(1);
    let out_path = fs_path + relative_path;
    if (file.type === "5" || out_path.endsWith("/")) {
      dirs++;
      try {
        FS.mkdir(out_path);
      }
      catch {}
    }
    else {
      FS.writeFile(out_path, new Uint8Array(file.buffer));
      written++;
    }
    if (written % 2000 === 0 && written > 0)
      status_text.textContent = `Extracting files... (${written} done)`;
  }
  status_text.textContent = `Extracted ${written} files and ${dirs} directories`;
  console.log("extract_tar: done, files =", written, "dirs =", dirs);
}

function untar(data) {

  let view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let base = data.byteOffset;

  function read_str(pos, len) {
    let end = pos;
    let limit = pos + len;
    while (end < limit && view.getUint8(end) !== 0) end++;
    return String.fromCharCode.apply(null, new Uint8Array(data.buffer, base + pos, end - pos));
  }

  function read_octal(pos, len) {
    let s = read_str(pos, len).replace(/\0/g, "").trim();
    if (!s) return 0;
    let v = parseInt(s, 8);
    return Number.isNaN(v) ? 0 : v;
  }

  let files = [];
  let pos = 0;
  let pax_path = null;
  let global_path = null;

  while (pos + 512 <= data.byteLength) {
    if (view.getUint32(pos, true) === 0) break;

    let name = read_str(pos, 100);
    let size = read_octal(pos + 124, 12);
    let type = read_str(pos + 156, 1) || "0";
    let prefix = read_str(pos + 345, 155);

    if (type === "x" || type === "g") {

      let p = pos + 512;
      let end = pos + 512 + size;
      let rec_path = null;
      while (p + 1 < end) {
        let sp = p;
        while (sp < end && view.getUint8(sp) !== 32) sp++;
        let rec_len = parseInt(read_str(p, sp - p), 10);
        if (!rec_len || Number.isNaN(rec_len)) break;
        let kv = read_str(sp + 1, p + rec_len - (sp + 1)).replace(/\n$/, "");
        let eq = kv.indexOf("=");
        if (eq > 0 && kv.slice(0, eq) === "path") rec_path = kv.slice(eq + 1);
        p += rec_len;
      }
      if (type === "x") pax_path = rec_path;
      else global_path = rec_path;
    }
    else {
      let full = pax_path || global_path || (prefix ? prefix + "/" + name : name);
      files.push({
        name: full,
        type: type,
        buffer: type === "0" ? data.buffer.slice(base + pos + 512, base + pos + 512 + size) : new ArrayBuffer(0)
      });
    }

    pos += 512 + Math.ceil(size / 512) * 512;
  }

  return files;
}

async function load_data() {

  if (!await check_db("/version") || !(await read_db("/version") == data_version)) {
    await delete_db();
    await write_db("/version", data_version);
  }

  const quality = "low";
  let data_url = `game/data_${quality}.tar.gz`;
  console.log("load_data: quality =", quality, "url =", data_url);
  await extract_tar(data_url, "/data", true);
  await apply_dev_assets(quality);
  console.log("load_data: extraction complete");
}

async function apply_dev_assets(quality) {
  const local = location.hostname === "127.0.0.1" || location.hostname === "localhost";
  const forced = new URLSearchParams(location.search).has("devpatch");
  if (!local && !forced) return;

  let entries;
  try {
    const res = await fetch(`game/dev_assets.json?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) return;
    entries = await res.json();
  } catch (e) {
    console.warn("dev assets: manifest unavailable", e);
    return;
  }

  for (const [virtual_path, relative_path] of Object.entries(entries)) {
    try {
      const url = `game/data_${quality}/${relative_path}?t=${Date.now()}`;
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) {
        console.warn("dev assets: failed", url, res.status);
        continue;
      }
      const parts = virtual_path.split("/");
      parts.pop();
      let dir = "/data";
      for (const part of parts) {
        dir += "/" + part;
        try { FS.mkdir(dir); } catch {}
      }
      FS.writeFile("/data/" + virtual_path, new Uint8Array(await res.arrayBuffer()));
      console.info("dev assets: applied", virtual_path);
    } catch (e) {
      console.warn("dev assets: failed", virtual_path, e);
    }
  }
}

async function load_idbfs() {
  idbfs_mount = FS.mount(IDBFS, {}, "/home").mount;
  await sync_idbfs(true);
}

function sync_idbfs(populate = false) {
  if (syncing_fs) return;
  syncing_fs = true;
  return new Promise((resolve, reject) => {
    idbfs_mount.type.syncfs(idbfs_mount, populate, (err) => {
      syncing_fs = false;
      if (err) reject(err);
      else resolve();
    });
  })
}

function wait_for_frame() {

  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    requestAnimationFrame(finish);
    setTimeout(finish, 250);
  });
}

function set_websocket_url(url) {
  if (typeof Module.websocket === "undefined")
    Module.websocket = {};
  if (typeof SOCKFS.websocketArgs !== "undefined")
    SOCKFS.websocketArgs.url = url;
  Module.websocket.url = url;
}

async function load_config() {
  let response = await fetch("config.json");
  config = await response.json();
  globalThis.config = config;
}

async function main() {
  globalThis.ready = true;
  await load_config();
  await load_idbfs();
  if (config.ws_enabled) {
    set_websocket_url(config.ws_proxy);
  }

  if (config.multiplayer_url) mp.configureMultiplayer(config.multiplayer_url);

  start_button.onclick = start_game;
  if (reset_button) reset_button.onclick = reset_cache;
  start_button.disabled = false;
  status_text.innerText = "";

  try {
    if (sessionStorage.getItem("solrally_autostart") === "1") {
      sessionStorage.removeItem("solrally_autostart");
      setTimeout(start_game, 250);
    }
  } catch (e) {}
}

async function reset_cache() {
  status_text.textContent = "Clearing cached game files...";
  if (reset_button) reset_button.style.display = "none";
  try {
    await delete_db();
  } catch (e) {
    console.warn("reset_cache: clear failed", e);
  }
  location.reload();
}

function watch_load() {

  let watchdog = setTimeout(() => {
    if (status_text.textContent === "Loading game files...") {
      status_text.textContent =
        "Loading game files... taking too long? Close other tabs with this site open, then reset the cache.";
      if (reset_button) reset_button.style.display = "inline-block";
    }
  }, 12000);
  return watchdog;
}

async function start_game() {
  status_text.textContent = "Loading game files...";
  start_button.disabled = true;
  if (reset_button) reset_button.style.display = "none";
  let watchdog = watch_load();
  try {
    await load_data();
  }
  catch (e) {
    clearTimeout(watchdog);
    status_text.textContent = `Failed to load game files: ${e.message || e}`;
    start_button.disabled = false;
    if (reset_button) reset_button.style.display = "inline-block";
    throw e;
  }
  clearTimeout(watchdog);
  if (reset_button) reset_button.style.display = "none";
  await wait_for_frame();
  status_text.textContent = "Launching game...";

  await wait_for_frame();

  install_runtime_error_hooks();
  try {
    const canvas = document.getElementById("canvas");
    console.log("Canvas CSS size:", canvas.clientWidth, "x", canvas.clientHeight);
    console.log("Canvas drawing buffer:", canvas.width, "x", canvas.height);
    callMain(launchArgsFromURL());
    postRun();
    globalThis.__solrallyGameStarted = true;

    (function waitForNicknameGate(attempt) {
      if (typeof globalThis.__solrallyMaybeShowNicknameGate === 'function')
        globalThis.__solrallyMaybeShowNicknameGate();
      else if (attempt < 80)
        setTimeout(function () { waitForNicknameGate(attempt + 1); }, 100);
    })(0);
  } catch (e) {
    console.error("run() failed:", e);
    if (heal_stale_engine(e)) return;
    show_fatal(`Game launch failed: ${e.message || e}`);
    start_button.disabled = false;
    throw e;
  }
  info_container.style.zIndex = 0;
  info_container.style.display = "none";
  if (landing_stack) { landing_stack.style.zIndex = 0; landing_stack.style.display = "none"; }
  if (bg_video) { bg_video.pause(); bg_video.style.display = "none"; }
  globalThis.set_touch_controls(true);
  sync_idbfs();

  console.warn("Warning: Opening devtools may harm the game's performance.");
}

let runtime_hooks_installed = false;
function install_runtime_error_hooks() {
  if (runtime_hooks_installed) return;
  runtime_hooks_installed = true;
  const orig_printErr = Module.printErr;
  Module.printErr = function (text) {
    if (orig_printErr) orig_printErr(text);
    else if (console.warn) console.warn(text);
    record_runtime_log(String(text));
  };
  Module.onAbort = function (msg) {
    console.error("Game aborted:", msg);
    if (heal_stale_engine(msg)) return;
    show_fatal(`Game aborted: ${msg || "see console (Info level) for details"}\n${recent_runtime_log()}`);
    start_button.disabled = false;
  };
  window.addEventListener("error", (e) => {
    if (!e.filename || e.filename.includes("solrally") || e.filename.includes("script.js")) {
      console.error("window.onerror:", e.message);
      record_runtime_log("window.onerror: " + e.message);
    }
  });
}

let runtime_log_lines = [];
function record_runtime_log(text) {
  runtime_log_lines.push(text);
  if (runtime_log_lines.length > 20) runtime_log_lines.shift();
}
function recent_runtime_log() {
  return runtime_log_lines.slice(-10).join("\n");
}
function show_fatal(msg) {
  status_text.textContent = msg;

  info_container.style.display = "";
  info_container.style.zIndex = 2;
  if (landing_stack) { landing_stack.style.display = ""; landing_stack.style.zIndex = 2; }
  if (bg_video) { bg_video.style.display = ""; bg_video.play().catch(() => {}); }
  globalThis.set_touch_controls(false);
  start_button.disabled = false;
}

Module["canvas"] = document.getElementById("canvas")

globalThis.main = main;
globalThis.sync_idbfs = sync_idbfs;
globalThis.load_idbfs = load_idbfs;

let poll_runtime_interval = setInterval(() => {
  if (globalThis.ready) {
    main();
    clearInterval(poll_runtime_interval);
  }
}, 100);

(function install_submit_toast() {
  const toast = document.createElement("div");
  toast.id = "submit_toast";
  toast.setAttribute("role", "status");
  Object.assign(toast.style, {
    position: "fixed",
    left: "50%",
    bottom: "24px",
    transform: "translateX(-50%)",
    maxWidth: "90vw",
    padding: "10px 18px",
    borderRadius: "999px",
    background: "rgba(8, 12, 20, 0.9)",
    border: "1px solid rgba(255, 255, 255, 0.35)",
    color: "#ffffff",
    font: "600 14px/1.3 system-ui, sans-serif",
    textAlign: "center",
    pointerEvents: "none",
    zIndex: "9999",
    display: "none",
  });
  document.body.appendChild(toast);

  function sanitizeStatus(s) {
    if (/^Recorded on Neon/i.test(s) && /Tx\s+guest-/i.test(s)) {
      return "Lap not saved - sign in with a nickname to post a record";
    }
    const queued = /^Recorded on Neon:\s*(.*?)\s*\/\s*(.*?)\.\s*Tx\s+local-\d+\.\.\.$/i
      .exec(s);
    if (queued) {
      return "Leaderboard unreachable - " + queued[1] + " / " + queued[2] +
        " saved in this browser, retrying";
    }
    if (/^Recorded on Neon/i.test(s) && /Tx\s+local-/i.test(s)) {
      return "Leaderboard unreachable - lap saved in this browser, retrying";
    }
    return s;
  }
  let last_msg = "";
  let hide_at = 0;
  setInterval(() => {
    const msg = sanitizeStatus(String(globalThis.__solrallyStatus || ""));
    const now = Date.now();
    if (msg && msg !== last_msg) {
      last_msg = msg;
      toast.textContent = msg;
      toast.style.display = "block";
      hide_at = now + 7000;
    } else if (hide_at && now > hide_at) {
      toast.style.display = "none";
      hide_at = 0;
    }
  }, 400);
})();

(function install_touch_controls() {
  const specs = {
    ArrowUp:    { key: "ArrowUp",    code: "ArrowUp",    keyCode: 38 },
    ArrowDown:  { key: "ArrowDown",  code: "ArrowDown",  keyCode: 40 },
    ArrowLeft:  { key: "ArrowLeft",  code: "ArrowLeft",  keyCode: 37 },
    ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
    Space:      { key: " ",          code: "Space",      keyCode: 32 },
    Enter:      { key: "Enter",      code: "Enter",      keyCode: 13 },
    Escape:     { key: "Escape",     code: "Escape",     keyCode: 27 },
    Backspace:  { key: "Backspace",  code: "Backspace",  keyCode: 8  },
    KeyN:       { key: "n",          code: "KeyN",       keyCode: 78 },
    KeyV:       { key: "v",          code: "KeyV",       keyCode: 86 },
  };

  const overlay = document.getElementById("touch_controls");
  const canvas = document.getElementById("canvas");
  const pointer_keys = new Map();
  const key_holders = new Map();
  const held_buttons = new Map();

  const query = new URLSearchParams(location.search);
  const touch_capable = query.has("touch") ||
    (navigator.maxTouchPoints || 0) > 0 ||
    (typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches);
  let game_running = false;

  function dispatch_key(name, down) {
    const spec = specs[name];
    if (!spec) return;
    const event = new KeyboardEvent(down ? "keydown" : "keyup", {
      key: spec.key,
      code: spec.code,
      bubbles: false,
      cancelable: true,
      repeat: false,
    });

    Object.defineProperties(event, {
      keyCode:  { get: () => spec.keyCode },
      which:    { get: () => spec.keyCode },
      charCode: { get: () => (down && spec.keyCode === 32 ? 32 : 0) },
    });

    [window, document, canvas].forEach((target) => {
      if (target) target.dispatchEvent(event);
    });
  }

  function release_pointer(pointer_id) {
    const button = pointer_keys.get(pointer_id);
    if (!button) return;
    pointer_keys.delete(pointer_id);
    const name = button.dataset.key;
    const holders = (key_holders.get(name) || 1) - 1;
    if (holders > 0) {
      key_holders.set(name, holders);
      return;
    }
    key_holders.delete(name);
    held_buttons.delete(name);
    button.classList.remove("down");
    dispatch_key(name, false);
  }

  function release_all() {
    Array.from(pointer_keys.keys()).forEach(release_pointer);
  }

  if (overlay) {
    overlay.querySelectorAll(".touch_btn").forEach((button) => {
      const name = button.dataset.key;
      if (!specs[name]) return;
      held_buttons.set(name, button);

      button.addEventListener("pointerdown", (event) => {
        event.preventDefault();
        if (pointer_keys.has(event.pointerId)) return;
        pointer_keys.set(event.pointerId, button);
        const holders = (key_holders.get(name) || 0) + 1;
        key_holders.set(name, holders);
        button.classList.add("down");
        if (holders === 1) dispatch_key(name, true);
        try { button.setPointerCapture(event.pointerId); } catch (e) {}
      });
      ["pointerup", "pointercancel", "lostpointercapture"].forEach((type) => {
        button.addEventListener(type, (event) => release_pointer(event.pointerId));
      });
      button.addEventListener("contextmenu", (event) => event.preventDefault());
      button.addEventListener("dragstart", (event) => event.preventDefault());
    });
  }

  window.addEventListener("blur", release_all);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) release_all();
  });

  globalThis.set_touch_controls = function (running) {
    game_running = !!running;
    if (!overlay) return;
    const show = game_running && touch_capable;
    overlay.classList.toggle("enabled", show);
    overlay.setAttribute("aria-hidden", show ? "false" : "true");
    if (!show) release_all();
  };

  globalThis.set_touch_controls(false);
})();
