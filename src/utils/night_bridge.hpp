//
//  SuperTuxKart - a fun racing game with go-kart
//  Copyright (C) 2004-2015  Steve Baker <sjbaker1@airmail.net>,
//  Copyright (C) 2004-2015  SuperTuxKart-Team
//
//  This program is free software; you can redistribute it and/or
//  modify it under the terms of the GNU General Public License
//  as published by the Free Software Foundation; either version 3
//  of the License, or (at your option) any later version.
//
//  This program is distributed in the hope that it will be useful,
//  but WITHOUT ANY WARRANTY; without even the implied warranty of
//  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
//  GNU General Public License for more details.
//
//  You should have received a copy of the GNU General Public License
//  along with this program; if not, write to the Free Software
//  Foundation, Inc., 59 Temple Place, Suite 330, Boston, MA  02111-1307, USA.
//

#ifndef HEADER_NIGHT_BRIDGE_HPP
#define HEADER_NIGHT_BRIDGE_HPP

#include <string>

/** \brief The only place that talks to midnight/browser.js.
 *
 *  Everything the game knows about Neon -- the ES module import, the
 *  wallet, the leaderboard query, the nickname -- lives behind this class so
 *  the rest of the codebase never has to remember two rules:
 *
 *  - **JS is async.** Nothing here blocks. Calls that want data back either
 *    publish it and you poll with the matching pollX(), or they set a status
 *    line you drain with pollStatus().
 *  - **A string crossing the boundary is an address, not a string.** EM_ASM
 *    substitutes $0 as an integer pointer. It has to be decoded on the JS
 *    side with solrallyNeon.readCString(). Getting this wrong silently
 *    submits a raw pointer where a track name should be.
 *
 *  On a native build every method is a no-op returning false, so call sites
 *  need no #ifdef of their own.
 */
class NightBridge
{
public:
    /** Start the dynamic import of the ES module if nothing has tried yet.
     *  Cheap and idempotent; safe to call every frame. */
    static void ensureModule();

    /** True once the module has registered globalThis.solrallyNeon. */
    static bool moduleReady();

    /** The failure reported by the module import, or "" if it has not failed.
     *  Lets a screen distinguish "still loading" from "will never arrive". */
    static std::string moduleError();

    /** Ask the injected wallet for an account. Result arrives asynchronously
     *  as a status line from pollStatus(). */
    static void connectWallet();

    /** Show the real /login.html UI as a DOM overlay over the canvas when
     *  the in-game Player Account screen opens. */
    static void showPlayerAccountOverlay();

    /** Hide the DOM overlay (called when the screen closes by any route). */
    static void hidePlayerAccountOverlay();

    /** Privy social sign-in. Result/status arrives through pollStatus(). */
    static void privySignIn(const std::string &provider);

    /** Start an email/SMS one-time-code sign-in. \a type is "email" or "sms". */
    static void privySendCode(const std::string &type,
                              const std::string &value);

    /** Finish a one-time-code sign-in started with privySendCode(). */
    static void privyVerifyCode(const std::string &type,
                                const std::string &value,
                                const std::string &code);

    /** Create the embedded wallets configured in privy-config.js. */
    static void privyCreateWallets();

    /** True once a Privy sign-in completed since the last call. Consumes it. */
    static bool consumePrivySignIn();

    /** First embedded wallet address JS is holding, or "". */
    static std::string privyWalletAddress();

    /** True if JS produced a status line since the last call, in which case
     *  \a out receives it. Consumes the message. */
    static bool pollStatus(std::string &out);

    /** Request the leaderboard for one track and game mode (both empty means
     *  every record) and, if it has landed, hand back the newline-separated
     *  rows in \a out. Returns false while the query is still in flight, so
     *  the caller can try again next frame. */
    static bool pollLeaderboard(std::string &out,
                                const std::string &track_id,
                                const std::string &mode);

    /** Remember a race the player just finished so it can be submitted later
     *  from the leaderboard screen. Called by World, not by the UI. */
    static void publishRaceResult(const std::string &track,
                                  const std::string &track_id,
                                  const std::string &kart,
                                  const std::string &player,
                                  float                lap_time_ms,
                                  const std::string &mode);

    /** True once a race has been published and not yet submitted. */
    static bool hasRaceResult();

    /** Human-readable track name of the published race, or "" if there is
     *  none. Used for the "you raced X" line on the leaderboard screen. */
    static std::string raceTrack();

    /** Drop the published race without submitting it. */
    static void clearRaceResult();

    /** Write the published race to Neon. Needs a connected wallet; failure
     *  is reported as a status line. */
    static void submitRaceResult();

    /** Record one completed Lap Trial lap (single player). Multiplayer laps
     *  are recorded by the browser client because each client owns its own
     *  lap stream; both land in the same `lap_trial_laps` table. */
    static void submitLapTrialLap(const std::string &track,
                                  const std::string &track_id,
                                  const std::string &kart,
                                  const std::string &player,
                                  int                lap,
                                  float              lap_time_ms,
                                  float              elapsed_ms,
                                  int                time_target_s);

    /** Wallet address JS is currently holding, or "". */
    static std::string connectedAccount();

    /** Set the nickname JS writes onto records. Empty clears it. */
    static void setNickname(const std::string &nickname);

    /** Copy the current Privy/local nickname into the active player profile
     *  and save it. Safe to call from any screen, including the main menu, so
     *  sign-in does not have to wait for the Player Account screen to tick. */
    static void adoptSignedInIdentity();

};   // NightBridge

#endif