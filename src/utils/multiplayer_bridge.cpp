//
//  SuperTuxKart - a fun racing game with go-kart
//  Copyright (C) 2026 SuperTuxKart-Team
//
//  This program is free software; you can redistribute it and/or
//  modify it under the terms of the GNU General Public License
//  as published by the Free Software Foundation; either version 3
//  of the License, or (at your option) any later version.
//

#include "utils/multiplayer_bridge.hpp"

#include "config/player_manager.hpp"
#include "guiengine/engine.hpp"
#include "network/network_config.hpp"
#include "states_screens/multiplayer_lobby.hpp"
#include "utils/string_utils.hpp"
#include "config/user_config.hpp"
#include "input/device_manager.hpp"
#include "input/input_device.hpp"
#include "input/input_manager.hpp"
#include "input/keyboard_device.hpp"
#include "karts/abstract_kart.hpp"
#include "karts/controller/ghost_controller.hpp"
#include "karts/ghost_kart.hpp"
#include "modes/linear_world.hpp"
#include "modes/world.hpp"
#include "network/remote_kart_info.hpp"
#include "race/race_manager.hpp"
#include "replay/replay_play.hpp"
#include "states_screens/state_manager.hpp"

#include <cmath>
#include <map>
#include <memory>
#include <string>

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#endif

// JS <-> C++ shared state layout. JavaScript fills globalThis.__stkMpBuf with
// consecutive groups of MP_STRIDE floats:
//   [server_id, px,py,pz, qx,qy,qz,qw, vx,vy,vz, lap]
#define MP_MAX_KARTS 8
#define MP_STRIDE    12
#define MP_STALE_SECONDS 6.0f

static std::map<int, std::shared_ptr<GhostKart> > s_ghosts;
static std::map<int, int>  s_server_to_world;   // server id -> world kart id
static std::map<int, float> s_last_seen;        // server id -> world time
static float s_state_buf[MP_MAX_KARTS * MP_STRIDE];
static char  s_track_buf[128];
static char  s_kart_buf[64];
static char  s_mode_buf[32];
static float s_time_target = 0.0f;
static char  s_ui_buf[16384];
static char  s_browser_buf[16384];
static int   s_ui_version = -1;
static int   s_browser_version = -1;
static std::string s_local_kart;
static bool  s_active = false;
static int   s_next_world_id = 1;
static int   s_frame = 0;
static int   s_last_lap = 0;
static bool  s_finish_sent = false;

// ---------------------------------------------------------------------------
void MultiplayerBridge::uiCreate(const std::string& name, int max_players,
                                 const std::string& track,
                                 const std::string& quality, int laps)
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        const api = globalThis.solrallyMp;
        if (api && api.uiCreate)
            api.uiCreate(api.readCString($0), $1, api.readCString($2),
                         api.readCString($3), $4);
    }, (int)name.c_str(), max_players, (int)track.c_str(),
       (int)quality.c_str(), laps);
#else
    (void)name; (void)max_players; (void)track; (void)quality; (void)laps;
#endif
}   // uiCreate

// ---------------------------------------------------------------------------
void MultiplayerBridge::uiJoin(const std::string& code, const std::string& name,
                               const std::string& quality)
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        const api = globalThis.solrallyMp;
        if (api && api.uiJoin)
            api.uiJoin(api.readCString($0), api.readCString($1), api.readCString($2));
    }, (int)code.c_str(), (int)name.c_str(), (int)quality.c_str());
#else
    (void)code; (void)name; (void)quality;
#endif
}   // uiJoin

// ---------------------------------------------------------------------------
void MultiplayerBridge::uiCreateRoom(const std::string& name,
                                     const std::string& room_name,
                                     bool is_public, int max_players,
                                     const std::string& track,
                                     const std::string& quality, int laps,
                                     bool auto_start, const std::string& kart,
                                     const std::string& identity,
                                     const std::string& mode, int time_target,
                                     int stake_usdc, const std::string& entry)
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        const api = globalThis.solrallyMp;
        if (api && api.uiCreateRoom)
            api.uiCreateRoom(api.readCString($0), api.readCString($1), $2, $3,
                             api.readCString($4), api.readCString($5), $6, $7,
                             api.readCString($8), api.readCString($9),
                             api.readCString($10), $11, $12,
                             api.readCString($13));
    }, (int)name.c_str(), (int)room_name.c_str(), is_public ? 1 : 0,
       max_players, (int)track.c_str(), (int)quality.c_str(), laps,
       auto_start ? 1 : 0, (int)kart.c_str(), (int)identity.c_str(),
       (int)mode.c_str(), time_target, stake_usdc, (int)entry.c_str());
#else
    (void)name; (void)room_name; (void)is_public; (void)max_players;
    (void)track; (void)quality; (void)laps; (void)auto_start;
    (void)kart; (void)identity; (void)mode; (void)time_target;
    (void)stake_usdc; (void)entry;
#endif
}   // uiCreateRoom

// ---------------------------------------------------------------------------
void MultiplayerBridge::uiJoinRoom(const std::string& code,
                                   const std::string& name,
                                   const std::string& quality,
                                   const std::string& identity,
                                   const std::string& entry)
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        const api = globalThis.solrallyMp;
        if (api && api.uiJoinRoom)
            api.uiJoinRoom(api.readCString($0), api.readCString($1),
                           api.readCString($2), api.readCString($3),
                           api.readCString($4));
    }, (int)code.c_str(), (int)name.c_str(), (int)quality.c_str(),
       (int)identity.c_str(), (int)entry.c_str());
#else
    (void)code; (void)name; (void)quality; (void)identity; (void)entry;
#endif
}   // uiJoinRoom

// ---------------------------------------------------------------------------
void MultiplayerBridge::uiQuickJoin(const std::string& name,
                                    const std::string& quality,
                                    const std::string& identity,
                                    const std::string& entry)
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        const api = globalThis.solrallyMp;
        if (api && api.uiQuickJoin)
            api.uiQuickJoin(api.readCString($0), api.readCString($1),
                            api.readCString($2), api.readCString($3));
    }, (int)name.c_str(), (int)quality.c_str(), (int)identity.c_str(),
       (int)entry.c_str());
#else
    (void)name; (void)quality; (void)identity; (void)entry;
#endif
}   // uiQuickJoin

// ---------------------------------------------------------------------------
void MultiplayerBridge::uiJoinSelected(const std::string& code,
                                       const std::string& name,
                                       const std::string& quality,
                                       const std::string& identity)
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        const api = globalThis.solrallyMp;
        if (api && api.uiJoinSelected)
            api.uiJoinSelected(api.readCString($0), api.readCString($1),
                               api.readCString($2), api.readCString($3));
    }, (int)code.c_str(), (int)name.c_str(), (int)quality.c_str(),
       (int)identity.c_str());
#else
    (void)code; (void)name; (void)quality; (void)identity;
#endif
}   // uiJoinSelected

// ---------------------------------------------------------------------------
void MultiplayerBridge::uiSetKart(const std::string& kart)
{
    setLocalKart(kart);
}   // uiSetKart

// ---------------------------------------------------------------------------
void MultiplayerBridge::uiSetTrack(const std::string& track, int laps)
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        const api = globalThis.solrallyMp;
        if (api && api.uiSetTrack) api.uiSetTrack(api.readCString($0), $1);
    }, (int)track.c_str(), laps);
#else
    (void)track; (void)laps;
#endif
}   // uiSetTrack

// ---------------------------------------------------------------------------
void MultiplayerBridge::uiSetReady()
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        const api = globalThis.solrallyMp;
        if (api && api.uiSetReady) api.uiSetReady();
    });
#endif
}   // uiSetReady

// ---------------------------------------------------------------------------
void MultiplayerBridge::uiStartRace()
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        const api = globalThis.solrallyMp;
        if (api && api.uiStartRace) api.uiStartRace();
    });
#endif
}   // uiStartRace

// ---------------------------------------------------------------------------
void MultiplayerBridge::uiRematch()
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        const api = globalThis.solrallyMp;
        if (api && api.uiRematch) api.uiRematch();
    });
#endif
}   // uiRematch

// ---------------------------------------------------------------------------
void MultiplayerBridge::uiCloseRoom()
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        const api = globalThis.solrallyMp;
        if (api && api.uiCloseRoom) api.uiCloseRoom();
    });
#endif
}   // uiCloseRoom

// ---------------------------------------------------------------------------
void MultiplayerBridge::uiCopyCode()
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        const api = globalThis.solrallyMp;
        if (api && api.uiCopyCode) api.uiCopyCode();
    });
#endif
}   // uiCopyCode

// ---------------------------------------------------------------------------
void MultiplayerBridge::uiShareLink()
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        const api = globalThis.solrallyMp;
        if (api && api.uiShareLink) api.uiShareLink();
    });
#endif
}   // uiShareLink

// ---------------------------------------------------------------------------
void MultiplayerBridge::uiLeaveRoom()
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        const api = globalThis.solrallyMp;
        if (api && api.uiLeaveRoom) api.uiLeaveRoom();
    });
#endif
    resetRace();
}   // uiLeaveRoom

// ---------------------------------------------------------------------------
void MultiplayerBridge::uiBrowse()
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        const api = globalThis.solrallyMp;
        if (api && api.uiBrowse) api.uiBrowse();
    });
#endif
}   // uiBrowse

// ---------------------------------------------------------------------------
std::string MultiplayerBridge::getInviteCode()
{
#ifdef __EMSCRIPTEN__
    char buf[64];
    for (int i = 0; i < 64; i++) buf[i] = 0;
    EM_ASM({
        const buf = $0;
        const code = globalThis.__stkMpInviteCode || "";
        const enc = new TextEncoder();
        const bytes = enc.encode(code);
        HEAPU8.set(bytes.subarray(0, Math.min(bytes.length, 63)), buf);
    }, (int)buf);
    return std::string(buf);
#else
    return std::string();
#endif
}   // getInviteCode

// ---------------------------------------------------------------------------
bool MultiplayerBridge::pollRoomUi(std::string& out)
{
#ifdef __EMSCRIPTEN__
    const int version = EM_ASM_INT({ return globalThis.__stkMpUiVersion || 0; });
    if (version == s_ui_version) return false;
    s_ui_version = version;

    EM_ASM({
        const buf = $0;
        const txt = globalThis.__stkMpUiBlob || "";
        const enc = new TextEncoder();
        for (let i = 0; i < 16384; i++) HEAPU8[buf + i] = 0;
        HEAPU8.set(enc.encode(txt), buf);
    }, (int)s_ui_buf);

    out = std::string(s_ui_buf);
    return true;
#else
    (void)out;
    return false;
#endif
}   // pollRoomUi

// ---------------------------------------------------------------------------
bool MultiplayerBridge::pollBrowserUi(std::string& out)
{
#ifdef __EMSCRIPTEN__
    const int version = EM_ASM_INT({ return globalThis.__stkMpBrowserVersion || 0; });
    if (version == s_browser_version) return false;
    s_browser_version = version;

    EM_ASM({
        const buf = $0;
        const txt = globalThis.__stkMpBrowserBlob || "";
        const enc = new TextEncoder();
        for (let i = 0; i < 16384; i++) HEAPU8[buf + i] = 0;
        HEAPU8.set(enc.encode(txt), buf);
    }, (int)s_browser_buf);

    out = std::string(s_browser_buf);
    return true;
#else
    (void)out;
    return false;
#endif
}   // pollBrowserUi

// ---------------------------------------------------------------------------
bool MultiplayerBridge::roomUiInRoom()
{
#ifdef __EMSCRIPTEN__
    return EM_ASM_INT({
        const lines = (globalThis.__stkMpUiBlob || "").split(String.fromCharCode(10));
        return lines.length > 8 && lines[8] === '1' ? 1 : 0;
    }) != 0;
#else
    return false;
#endif
}   // roomUiInRoom

// ---------------------------------------------------------------------------
void MultiplayerBridge::setLocalKart(const std::string& ident)
{
    s_local_kart = ident;
#ifdef __EMSCRIPTEN__
    EM_ASM({
        const api = globalThis.solrallyMp;
        if (api && api.setMyKart) api.setMyKart(api.readCString($0));
    }, (int)s_local_kart.c_str());
#endif
}   // setLocalKart

// ---------------------------------------------------------------------------
std::string MultiplayerBridge::getLocalKart()
{
    return s_local_kart;
}   // getLocalKart

// ---------------------------------------------------------------------------
void MultiplayerBridge::resetRace()
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        globalThis.__stkMpStart = null;
        globalThis.__stkMpBuf.length = 0;
    });
#endif
    for (std::map<int, std::shared_ptr<GhostKart> >::iterator it =
         s_ghosts.begin(); it != s_ghosts.end(); ++it)
    {
        if (it->second) it->second->hideNetworkKart();
    }
    s_active = false;
    s_ghosts.clear();
    s_server_to_world.clear();
    s_last_seen.clear();
    s_next_world_id = 1;
    s_last_lap = 0;
    s_finish_sent = false;
}   // resetRace

// ---------------------------------------------------------------------------
void MultiplayerBridge::pollStartRequest()
{
#ifdef __EMSCRIPTEN__
    // Returns the requested lap count, or 0 when there is no pending request.
    // The track and kart names are UTF-8 copied into C++ buffers through
    // HEAPU8. The kart comes from the authoritative server roster, so a guest
    // that only changed karts through JS still launches with the right model.
    int laps = EM_ASM_INT({
        const req = globalThis.__stkMpStart;
        if (!req || !req.track) return 0;
        const enc = new TextEncoder();
        const track = enc.encode(String(req.track));
        const kart = enc.encode(String(req.kart || globalThis.__stkMpMyKart || ""));
        const mode = enc.encode(String(req.mode || "race"));
        const tptr = $0;
        const tn = Math.min(track.length, 127);
        for (let i = 0; i < tn; i++) HEAPU8[tptr + i] = track[i];
        HEAPU8[tptr + tn] = 0;
        const kptr = $1;
        const kn = Math.min(kart.length, 63);
        for (let i = 0; i < kn; i++) HEAPU8[kptr + i] = kart[i];
        HEAPU8[kptr + kn] = 0;
        const mptr = $2;
        const mn = Math.min(mode.length, 31);
        for (let i = 0; i < mn; i++) HEAPU8[mptr + i] = mode[i];
        HEAPU8[mptr + mn] = 0;
        HEAPF32[$3 >> 2] = Number(req.timeTarget) || 0;
        globalThis.__stkMpStart = null;
        return Math.max(1, (req.laps | 0) || 3);
    }, (int)s_track_buf, (int)s_kart_buf, (int)s_mode_buf,
       (int)&s_time_target);
    if (laps > 0 && World::getWorld() == NULL)
    {
        if (s_kart_buf[0] != '\0')
            s_local_kart = std::string(s_kart_buf);
        startNetworkRace(std::string(s_track_buf), laps,
                         std::string(s_mode_buf), s_time_target);
    }
#else
    (void)s_track_buf;
    (void)s_kart_buf;
    (void)s_mode_buf;
    (void)s_time_target;
#endif
}   // pollStartRequest

// ---------------------------------------------------------------------------
void MultiplayerBridge::startNetworkRace(const std::string& track, int laps,
                                         const std::string& mode,
                                         float time_target)
{
    RaceManager* rm = RaceManager::get();
    if (rm == NULL) return;

    // The main menu resets active players on entry, so the connection the
    // kart-selection screen normally makes is gone when we bypass it. World
    // dereferences getActivePlayer(0) for the local kart, so recreate it and
    // route all input devices (keyboard + multitouch) to it.
    StateManager* sm = StateManager::get();
    if (sm->activePlayerCount() == 0)
    {
        PlayerProfile* profile = PlayerManager::getCurrentPlayer();
        if (profile == NULL && PlayerManager::get()->getNumPlayers() > 0)
            profile = PlayerManager::get()->getPlayer(0);
        InputDevice* device = NULL;
        if (input_manager != NULL &&
            input_manager->getDeviceManager() != NULL)
        {
            device = input_manager->getDeviceManager()->getKeyboard(0);
        }
        int id = sm->createActivePlayer(profile, device);
        if (input_manager != NULL &&
            input_manager->getDeviceManager() != NULL)
        {
            input_manager->getDeviceManager()->setSinglePlayer(
                sm->getActivePlayer(id));
        }
    }

    // Only the local player has real physics; remote karts are visual ghosts.
    rm->setNumKarts(1);
    rm->setNumPlayers(1);
    // setNumPlayers() default-constructs RemoteKartInfo with an empty kart
    // name and player id -1, which crashes during world creation. Provide a
    // complete record instead of going through the kart-selection screen.
    std::string local_kart = s_local_kart;
    if (local_kart.empty()) local_kart = std::string(UserConfigParams::m_default_kart);
    if (local_kart.empty()) local_kart = "emule";
    RemoteKartInfo local_info(0, local_kart, core::stringw(L"Player"), 0, false);
    rm->setPlayerKart(0, local_info);
    rm->setMajorMode(RaceManager::MAJOR_MODE_SINGLE);
    rm->setCoinTarget(0);
    // Multiplayer rooms can run a normal race or a simultaneous Lap Trial.
    // Lap Trial is driven by a time target; the lap count comes from the
    // mode itself, so the room's laps value is only meaningful for races.
    if (mode == "lap_trial" && time_target > 0.0f)
    {
        rm->setMinorMode(RaceManager::MINOR_MODE_LAP_TRIAL);
        rm->setTimeTarget(time_target);
    }
    else
    {
        rm->setMinorMode(RaceManager::MINOR_MODE_NORMAL_RACE);
    }
    rm->startSingleRace(track, laps, false);

    s_active = true;
    s_ghosts.clear();
    s_server_to_world.clear();
    s_last_seen.clear();
    s_next_world_id = 1;
    s_last_lap = 0;
    s_finish_sent = false;
}   // startNetworkRace

// ---------------------------------------------------------------------------
void MultiplayerBridge::ensureGhostKart(int server_id, const std::string& ident,
                                        const std::string& name, float hue)
{
    World* world = World::getWorld();
    if (world == NULL) return;
    if (s_ghosts.find(server_id) != s_ghosts.end()) return;
    if ((int)s_ghosts.size() >= MP_MAX_KARTS - 1) return;

    const int world_id = s_next_world_id++;

    ReplayPlay::ReplayData rd;
    rd.m_kart_list.push_back(ident);
    rd.m_name_list.push_back(core::stringw(name.c_str()));
    rd.m_kart_color.push_back(hue);
    rd.m_laps = RaceManager::get()->getNumLaps();

    std::shared_ptr<GhostKart> gk = std::make_shared<GhostKart>(
        ident, world_id, world_id + 1, hue, rd);

    // Kart::init() calls reset() internally, which calls GhostKart::update().
    // Switch to network mode BEFORE init so the empty replay vectors are
    // never indexed. The first state packet will place the kart correctly.
    gk->setNetworkState(Vec3(0.0f, 0.0f, 0.0f),
                        btQuaternion(0.0f, 0.0f, 0.0f, 1.0f), 0.0f);
    gk->init(RaceManager::KT_GHOST);
    gk->setController(new GhostController(gk.get(),
                                          core::stringw(name.c_str())));

    // Deliberately do NOT add this kart to World::m_karts. Per-kart world
    // arrays (LinearWorld::m_kart_info, WorldWithRank::m_kart_track_sector,
    // m_position_index) are sized once at race init; growing m_karts mid-race
    // makes those lookups go out of bounds (Graph::findRoadSector crash).
    // attachModel() already put the visual node in the scene root, so the
    // bridge drives update()/updateGraphics() for these ghosts directly.
    s_ghosts[server_id] = gk;
    s_server_to_world[server_id] = world_id;
}   // ensureGhostKart

// ---------------------------------------------------------------------------
void MultiplayerBridge::pollRemoteStates()
{
#ifdef __EMSCRIPTEN__
    // One EM_ASM call copies the whole queue into C++ memory; JS clears it.
    const int count = EM_ASM_INT({
        const buf = globalThis.__stkMpBuf;
        if (!buf || !buf.length) return 0;
        const n = Math.min((buf.length / 12) | 0, 8);
        const ptr = $0;
        for (let j = 0; j < n * 12; j++) HEAPF32[(ptr >> 2) + j] = buf[j];
        globalThis.__stkMpBuf.length = 0;
        return n;
    }, (int)s_state_buf);
#else
    const int count = 0;
#endif

    World* world = World::getWorld();
    if (world == NULL || count <= 0) return;

    const float now = world->getTime();

    for (int i = 0; i < count; i++)
    {
        const float* f = s_state_buf + i * MP_STRIDE;
        const int server_id = (int)f[0];
        if (server_id <= 0) continue;

        if (s_ghosts.find(server_id) == s_ghosts.end())
        {
            // ident/name/hue are sent once with the first state; defaults are
            // the local player's kart so a late join still renders something.
            AbstractKart* local = world->getPlayerKart(0);
            std::string ident = local ? local->getIdent() : std::string("emule");
            std::string name = "RACER";
            float hue = 0.0f;
#ifdef __EMSCRIPTEN__
            // Optional metadata buffer: [id, hue] plus a UTF-8 name string is
            // overkill; JS sets globalThis.__stkMpMeta[id] when it announces a
            // player. Keep the default ident for now.
#endif
            ensureGhostKart(server_id, ident, name, hue);
        }

        std::map<int, std::shared_ptr<GhostKart> >::iterator it =
            s_ghosts.find(server_id);
        if (it == s_ghosts.end()) continue;

        btQuaternion rot(f[4], f[5], f[6], f[7]);
        // f[8..10] are velocity components; use their magnitude for wheel spin.
        const float speed = sqrtf(f[8] * f[8] + f[9] * f[9] + f[10] * f[10]);
        it->second->setNetworkState(Vec3(f[1], f[2], f[3]), rot, speed);
        s_last_seen[server_id] = now;
    }
}   // pollRemoteStates

// ---------------------------------------------------------------------------
void MultiplayerBridge::updateGhostKarts(float dt)
{
    // Remote karts are intentionally not in World::m_karts (see
    // ensureGhostKart). Drive their transforms and scene nodes here, once per
    // rendered frame, in the same window as World::updateGraphics().
    for (std::map<int, std::shared_ptr<GhostKart> >::iterator it =
         s_ghosts.begin(); it != s_ghosts.end(); ++it)
    {
        GhostKart* gk = it->second.get();
        // One physics tick is enough: network mode just copies the latest
        // transform pushed by pollRemoteStates() and updates the kart model.
        gk->update(1);
        gk->updateGraphics(dt);
    }
}   // updateGhostKarts

// ---------------------------------------------------------------------------
void MultiplayerBridge::expireStaleKarts()
{
    World* world = World::getWorld();
    if (world == NULL) return;
    const float now = world->getTime();

    for (std::map<int, float>::iterator it = s_last_seen.begin();
         it != s_last_seen.end(); ++it)
    {
        if (now - it->second > MP_STALE_SECONDS)
        {
            std::map<int, std::shared_ptr<GhostKart> >::iterator g =
                s_ghosts.find(it->first);
            if (g != s_ghosts.end()) g->second->hideNetworkKart();
        }
    }
}   // expireStaleKarts

// ---------------------------------------------------------------------------
void MultiplayerBridge::publishLocalState()
{
#ifdef __EMSCRIPTEN__
    // Called every other frame; the JS bridge further throttles to 10 Hz and
    // the Worker clamps at 80 ms, so the relay stays inside its free budget.
    if ((++s_frame & 1) != 0) return;

    World* world = World::getWorld();
    if (world == NULL) return;
    AbstractKart* kart = world->getPlayerKart(0);
    if (kart == NULL) return;

    const Vec3& p = kart->getXYZ();
    const btQuaternion r = kart->getRotation();
    const Vec3& v = kart->getVelocity();
    int lap = 0;
    LinearWorld* lw = dynamic_cast<LinearWorld*>(world);
    if (lw != NULL)
    {
        lap = lw->getLapForKart(kart->getWorldKartId());
        // Report every crossing, including the first completed lap. The old
        // `s_last_lap > 0` guard silently dropped lap 1 from the room's lap
        // events and the persisted Lap Trial history.
        if (lap > s_last_lap)
        {
            EM_ASM({
                const api = globalThis.solrallyMp;
                if (api && api.uiLap) api.uiLap($0, $1);
            }, lap, world->getTime());
        }
        s_last_lap = lap;
    }

    // The room server only knows a race is over when every connected player
    // reports a finish time. Send it once when the local kart crosses the line.
    if (kart->hasFinishedRace() && !s_finish_sent)
    {
        s_finish_sent = true;
        int finished_laps = 0;
        float progress = 0.0f;
        if (lw != NULL)
        {
            finished_laps = lw->getFinishedLapsOfKart(kart->getWorldKartId());
            progress = lw->getDistanceDownTrackForKart(kart->getWorldKartId(), false);
        }
        EM_ASM({
            const api = globalThis.solrallyMp;
            if (api && api.uiFinish) api.uiFinish($0, $1, $2);
        }, kart->getFinishTime(), finished_laps, progress);
    }

    EM_ASM({
        if (globalThis.solrallyMp && globalThis.solrallyMp.publishLocalState)
        {
            globalThis.solrallyMp.publishLocalState(
                $0, $1, $2,
                $3, $4, $5, $6,
                $7, $8, $9,
                $10
            );
        }
    }, p.x(), p.y(), p.z(), r.x(), r.y(), r.z(), r.w(),
       v.x(), v.y(), v.z(), lap);
#else
    (void)s_frame;
#endif
}   // publishLocalState

// ---------------------------------------------------------------------------
void MultiplayerBridge::update()
{
#ifdef __EMSCRIPTEN__
    pollStartRequest();
#endif
    if (!s_active) return;

    pollRemoteStates();
    updateGhostKarts(1.0f / 60.0f);
    publishLocalState();
    expireStaleKarts();
}   // update

// ---------------------------------------------------------------------------
bool MultiplayerBridge::isActive()
{
    return s_active;
}   // isActive

// ---------------------------------------------------------------------------
#ifdef __EMSCRIPTEN__
// JS entry points that open the single online screen. They live in this
// translation unit because it is always linked into the wasm build; the
// equivalent hooks in main_menu_screen.cpp were being dropped by the linker.
static void openSolRallyMultiplayer()
{
    NetworkConfig::get()->unsetNetworking();
    MultiplayerLobby* lobby = MultiplayerLobby::getShared();
    if (dynamic_cast<MultiplayerLobby*>(GUIEngine::getCurrentScreen()) == NULL)
        lobby->push();
}   // openSolRallyMultiplayer

extern "C" void EMSCRIPTEN_KEEPALIVE solarallyOpenMultiplayer()
{
    openSolRallyMultiplayer();
}   // solarallyOpenMultiplayer

extern "C" void EMSCRIPTEN_KEEPALIVE solarallyOpenMultiplayerLobby()
{
    openSolRallyMultiplayer();
}   // solarallyOpenMultiplayerLobby

extern "C" void EMSCRIPTEN_KEEPALIVE solarallyOpenMultiplayerCreate()
{
    openSolRallyMultiplayer();
}   // solarallyOpenMultiplayerCreate

// ---------------------------------------------------------------------------
// Local verification helper: fills the create wizard's room-name box so an
// automated run can walk name -> track -> mode -> kart without typing.
extern "C" void EMSCRIPTEN_KEEPALIVE solrallyMpFillRoomName()
{
    MultiplayerLobby::getShared()->setRoomName("TEST ROOM");
}   // solrallyMpFillRoomName

// ---------------------------------------------------------------------------
// Verification helper: returns true if the multiplayer lobby screen has been
// fully initialized (widgets are available). The JS side can call this to
// avoid calling other hooks before the screen is ready.
extern "C" bool EMSCRIPTEN_KEEPALIVE solarallyLobbyReady()
{
    MultiplayerLobby* lobby = MultiplayerLobby::getShared();
    if (lobby == NULL) return false;
    // Check that the create step label widget has been populated (happens in
    // loadedFromFile after the screen is fully initialized).
    return lobby->isLoaded();
}   // solarallyLobbyReady
#endif

// ---------------------------------------------------------------------------
#ifdef __EMSCRIPTEN__
// Local verification helper: returns the current lobby widget texts and
// geometry as "id|text|x|y|w|h|visible|active" lines. The JS side reads the
// pointer with Module.UTF8ToString(); this is not used by the shipped UI.
extern "C" const char* EMSCRIPTEN_KEEPALIVE solarallyDumpLobbyUi()
{
    static std::string dump;
    dump.clear();
    MultiplayerLobby* lobby = MultiplayerLobby::getShared();
    if (lobby == NULL || GUIEngine::getCurrentScreen() != lobby)
        return dump.c_str();

    static const char* ids[] = {
        "view_landing", "view_browse", "view_create", "view_kart",
        "view_lobby", "view_results",
        "browse_status", "browse_detail", "rooms", "browse_join",
        "room_title", "room_status", "countdown", "room_code", "track_info",
        "host_info", "laps_info", "track_icon", "lobby_track_preview",
        "copy_code", "change_track", "ready", "start", "close_room",
        "leave_room", "roster", "result_list",
        "landing_status", "create_status", "kart_status",
        "create_step_label", "create_step_name", "create_step_track",
        "create_step_mode", "room_name", "tracks", "difficulty", "gamemode",
        "create_next", "create_back",
        "pill_karts", "pill_tracks", "pill_modes",
        "room_code_icon", "host_info_icon", "laps_info_icon"
    };
    for (const char* id : ids)
    {
        GUIEngine::Widget* w = lobby->getWidget(id);
        if (w == NULL) continue;
        dump += id;
        dump += "|";
        dump += StringUtils::wideToUtf8(w->getText());
        dump += "|";
        dump += StringUtils::toString(w->m_x);
        dump += "|";
        dump += StringUtils::toString(w->m_y);
        dump += "|";
        dump += StringUtils::toString(w->m_w);
        dump += "|";
        dump += StringUtils::toString(w->m_h);
        dump += "|";
        dump += w->isVisible() ? "1" : "0";
        dump += "|";
        dump += w->isActivated() ? "1" : "0";
        dump += "\n";
    }
    return dump.c_str();
}   // solarallyDumpLobbyUi
#endif


// ---------------------------------------------------------------------------
#ifdef __EMSCRIPTEN__
extern "C" void EMSCRIPTEN_KEEPALIVE solarallyDebugBrowse()
{
    MultiplayerLobby* lobby = MultiplayerLobby::getShared();
    if (lobby == NULL) return;
    if (GUIEngine::getCurrentScreen() != lobby)
        lobby->push();
    lobby->debugShowBrowse();
}   // solarallyDebugBrowse
#endif
