// One in-game screen for the full online multiplayer flow. The browser owns
// the socket (wasm/web/multiplayer.js); this screen only sends bridge actions
// and renders the snapshots JavaScript publishes.

#include "states_screens/multiplayer_kart_selection.hpp"
#include "states_screens/multiplayer_lobby.hpp"

#include "config/player_manager.hpp"
#include "config/player_profile.hpp"
#include "config/user_config.hpp"
#include "graphics/irr_driver.hpp"
#include "guiengine/engine.hpp"
#include "guiengine/skin.hpp"
#include "io/file_manager.hpp"
#include "karts/kart_properties.hpp"
#include "karts/kart_properties_manager.hpp"
#include "race/race_manager.hpp"
#include "states_screens/state_manager.hpp"
#include "tracks/track.hpp"
#include "tracks/track_manager.hpp"
#include "utils/multiplayer_bridge.hpp"
#include "utils/night_bridge.hpp"
#include "utils/string_utils.hpp"
#include "utils/translation.hpp"

#include <cctype>
#include <cstdlib>
#include <sstream>

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#endif

MultiplayerLobby* MultiplayerLobby::s_instance = NULL;

// ---------------------------------------------------------------------------
/** Keep the host's room name tidy without inventing one for them. The Worker
 *  also clamps to 32 characters, so the GUI applies the same limit. */
static std::string trimmedRoomName(const std::string& input)
{
    size_t begin = 0;
    size_t end = input.size();
    while (begin < end && std::isspace((unsigned char)input[begin])) begin++;
    while (end > begin && std::isspace((unsigned char)input[end - 1])) end--;
    return input.substr(begin, end - begin).substr(0, 32);
}   // trimmedRoomName

// ---------------------------------------------------------------------------
/** Sprite indexes in the Active Rooms icon bank. Keep in sync with init(). */
enum RoomIcon
{
    ROOM_ICON_WAITING = 0,
    ROOM_ICON_AVAILABLE,
    ROOM_ICON_FULL,
    ROOM_ICON_ARROW
};   // RoomIcon

// ---------------------------------------------------------------------------
MultiplayerLobby::MultiplayerLobby() : Screen("multiplayer_lobby.stkgui")
{
    for (int i = 0; i < 6; i++) m_views[i] = NULL;
    m_landing_status = NULL; m_name = NULL; m_code = NULL; m_entry = NULL;
    m_browse_status = NULL; m_browse_detail = NULL; m_rooms = NULL;
    m_room_icons = NULL; m_browse_empty_icon = NULL;
    m_browse_empty_title = NULL; m_browse_empty_hint = NULL;
    m_create_status = NULL; m_create_step_label = NULL;
    for (int i = 0; i < 3; i++) m_create_steps[i] = NULL;
    m_room_name = NULL; m_room_name_element = NULL; m_is_public = NULL;
    m_auto_start = NULL; m_track_grid = NULL; m_difficulty = NULL;
    m_gamemode = NULL; m_laps = NULL;
    m_seats = NULL; m_time_target = NULL; m_stake = NULL;
    m_kart_status = NULL; m_karts = NULL;
    m_room_title = NULL; m_room_status = NULL; m_countdown = NULL;
    m_room_code = NULL; m_track_info = NULL; m_host_info = NULL;
    m_laps_info = NULL; m_lobby_preview = NULL;
    m_roster = NULL; m_result_list = NULL;
    m_kart_locks_ready = false;
    m_focus_rooms = false;
    m_last_room_selection = -2;
    m_view = VIEW_LANDING;
    m_resume_view = VIEW_LANDING;
    m_pending = PENDING_NONE;
    m_pending_room.laps = 4;
    m_pending_room.seats = 4;
    m_pending_room.time_target = 0;
    m_pending_room.stake_usdc = 0;
    m_pending_room.is_public = true;
    m_pending_room.auto_start = false;
    m_pending_room.mode = "race";
    m_pending_room.quality = "low";
    m_pending_room.entry = "free";
    m_last_in_room = false;
    m_last_phase = "";
    m_create_step = 0;
    m_create_defaults_applied = false;
    m_text_colors_overridden = false;

    // GUIEngine::switchToScreen() only shows registered screens.
    GUIEngine::addScreenToList(this);
    s_instance = this;
}   // MultiplayerLobby

// ---------------------------------------------------------------------------
/** Skin text colors are global, so whiten them only while this screen is
 *  active and remember the previous values for tearDown(). */
void MultiplayerLobby::applyWhiteText()
{
    if (m_text_colors_overridden) return;

    static const char* names[TEXT_COLOR_COUNT] =
    {
        "text::neutral", "text::focused", "brighttext::neutral",
        "emphasis_text::neutral", "emphasis_text::focused"
    };

    for (int i = 0; i < TEXT_COLOR_COUNT; i++)
        m_old_text_colors[i] = GUIEngine::Skin::getColor(names[i]);

    const irr::video::SColor white(255, 255, 255, 255);
    for (int i = 0; i < TEXT_COLOR_COUNT; i++)
        GUIEngine::Skin::setConfigColor(names[i], white);

    m_text_colors_overridden = true;
}   // applyWhiteText

// ---------------------------------------------------------------------------
void MultiplayerLobby::restoreTextColors()
{
    if (!m_text_colors_overridden) return;

    static const char* names[TEXT_COLOR_COUNT] =
    {
        "text::neutral", "text::focused", "brighttext::neutral",
        "emphasis_text::neutral", "emphasis_text::focused"
    };

    for (int i = 0; i < TEXT_COLOR_COUNT; i++)
        GUIEngine::Skin::setConfigColor(names[i], m_old_text_colors[i]);

    m_text_colors_overridden = false;
}   // restoreTextColors

// ---------------------------------------------------------------------------
void MultiplayerLobby::loadedFromFile()
{
    applyWhiteText();

    m_views[VIEW_LANDING] = getWidget<GUIEngine::Widget>("view_landing");
    m_views[VIEW_BROWSE]  = getWidget<GUIEngine::Widget>("view_browse");
    m_views[VIEW_CREATE]  = getWidget<GUIEngine::Widget>("view_create");
    m_views[VIEW_KART]    = getWidget<GUIEngine::Widget>("view_kart");
    m_views[VIEW_LOBBY]   = getWidget<GUIEngine::Widget>("view_lobby");
    m_views[VIEW_RESULTS] = getWidget<GUIEngine::Widget>("view_results");

    m_landing_status = getWidget<GUIEngine::LabelWidget>("landing_status");
    m_name = getWidget<GUIEngine::TextBoxWidget>("name");
    m_code = getWidget<GUIEngine::TextBoxWidget>("code");
    m_entry = getWidget<GUIEngine::SpinnerWidget>("entry");

    m_browse_status = getWidget<GUIEngine::LabelWidget>("browse_status");
    m_browse_detail = getWidget<GUIEngine::LabelWidget>("browse_detail");
    m_rooms = getWidget<GUIEngine::ListWidget>("rooms");
    m_browse_empty_icon = getWidget<GUIEngine::IconButtonWidget>("empty_state_icon");
    m_browse_empty_title = getWidget<GUIEngine::LabelWidget>("browse_empty_title");
    m_browse_empty_hint = getWidget<GUIEngine::LabelWidget>("browse_empty_hint");

    m_create_status = getWidget<GUIEngine::LabelWidget>("create_status");
    m_create_step_label = getWidget<GUIEngine::LabelWidget>("create_step_label");
    m_create_steps[0] = getWidget<GUIEngine::Widget>("create_step_name");
    m_create_steps[1] = getWidget<GUIEngine::Widget>("create_step_track");
    m_create_steps[2] = getWidget<GUIEngine::Widget>("create_step_mode");
    m_room_name = getWidget<GUIEngine::TextBoxWidget>("room_name");
    m_room_name_element = NULL;
    m_is_public = getWidget<GUIEngine::CheckBoxWidget>("is_public");
    m_auto_start = getWidget<GUIEngine::CheckBoxWidget>("auto_start");
    m_track_grid = getWidget<GUIEngine::DynamicRibbonWidget>("tracks");
    m_difficulty = getWidget<GUIEngine::RibbonWidget>("difficulty");
    m_gamemode = getWidget<GUIEngine::DynamicRibbonWidget>("gamemode");
    m_laps = getWidget<GUIEngine::SpinnerWidget>("laps");
    m_create_next = getWidget<GUIEngine::ButtonWidget>("create_next");
    m_seats = getWidget<GUIEngine::SpinnerWidget>("seats");
    m_time_target = getWidget<GUIEngine::SpinnerWidget>("time_target");
    m_stake = getWidget<GUIEngine::SpinnerWidget>("stake");

    m_kart_status = getWidget<GUIEngine::LabelWidget>("kart_status");
    m_karts = getWidget<GUIEngine::DynamicRibbonWidget>("karts");

    m_room_title = getWidget<GUIEngine::LabelWidget>("room_title");
    m_room_status = getWidget<GUIEngine::LabelWidget>("room_status");
    m_countdown = getWidget<GUIEngine::LabelWidget>("countdown");
    m_room_code = getWidget<GUIEngine::LabelWidget>("room_code");
    m_track_info = getWidget<GUIEngine::LabelWidget>("track_info");
    m_host_info = getWidget<GUIEngine::LabelWidget>("host_info");
    m_laps_info = getWidget<GUIEngine::LabelWidget>("laps_info");
    m_lobby_preview = getWidget<GUIEngine::IconButtonWidget>("lobby_track_preview");
    m_roster = getWidget<GUIEngine::ListWidget>("roster");

    m_result_list = getWidget<GUIEngine::ListWidget>("result_list");

    m_track_ids.clear();
    if (m_track_grid != NULL && track_manager != NULL)
    {
        m_track_grid->clearItems();
        for (unsigned int i = 0; i < track_manager->getNumberOfTracks(); i++)
        {
            const Track* t = track_manager->getTrack(i);
            if (t == NULL) continue;
            m_track_ids.push_back(t->getIdent());
            m_track_grid->addItem(t->getName(), t->getIdent(),
                t->getScreenshotFile(), 0,
                GUIEngine::IconButtonWidget::ICON_PATH_TYPE_ABSOLUTE);
        }
        if (!m_track_ids.empty())
        {
            std::string initial = m_track_ids[0];
            for (size_t i = 0; i < m_track_ids.size(); i++)
                if (m_track_ids[i] == "ravenbridge_mansion") { initial = m_track_ids[i]; break; }
            m_initial_track = initial;
        }
    }

    // Fill the item list here while the kart manager is loaded; the actual
    // display build is deferred to init(), when the ribbon has a real size.
    m_kart_ids.clear();
    if (m_karts != NULL && kart_properties_manager != NULL)
    {
        m_karts->clearItems();
        for (int i = 0; i < (int)kart_properties_manager->getNumberOfKarts(); i++)
        {
            const KartProperties* k = kart_properties_manager->getKartById(i);
            if (k == NULL) continue;
            m_kart_ids.push_back(k->getIdent());
            m_karts->addItem(k->getName(), k->getIdent(), k->getAbsoluteIconFile(),
                             0, GUIEngine::IconButtonWidget::ICON_PATH_TYPE_ABSOLUTE);
        }
    }
    if (m_difficulty != NULL)
    {
        // Mirror the singleplayer default difficulty, clamped to the three
        // ribbons this screen offers.
        int difficulty = UserConfigParams::m_difficulty;
        if (difficulty < 0 || difficulty > 2) difficulty = 1;
        m_difficulty->setSelection(difficulty, PLAYER_ID_GAME_MASTER);
    }
    if (m_seats != NULL)
    {
        m_seats->clearLabels();
        m_seats->addLabel(_("2"));
        m_seats->addLabel(_("4"));
        m_seats->addLabel(_("6"));
        m_seats->addLabel(_("8"));
        m_seats->setValue(1);
    }
    if (m_gamemode != NULL)
    {
        m_gamemode->clearItems();

        irr::core::stringw race = irr::core::stringw(_("Race")) + L"\n";
        race += _("Weapons allowed - may the fastest racer win!");
        m_gamemode->addItem(race, "race",
            RaceManager::getIconOf(RaceManager::MINOR_MODE_NORMAL_RACE));

        irr::core::stringw lap_trial = irr::core::stringw(_("Lap Trial")) + L"\n";
        lap_trial += _("Complete as many laps as possible before time runs out.");
        m_gamemode->addItem(lap_trial, "lap_trial",
            RaceManager::getIconOf(RaceManager::MINOR_MODE_LAP_TRIAL));
    }
    if (m_time_target != NULL)
    {
        m_time_target->clearLabels();
        for (int minutes = 1; minutes <= 15; minutes++)
            m_time_target->addLabel(StringUtils::toWString(
                StringUtils::toString(minutes) + " min"));
        m_time_target->setValue(2);   // 3 minutes
    }
    if (m_stake != NULL) { m_stake->clearLabels(); m_stake->addLabel(_("Free")); m_stake->setValue(0); m_stake->setActive(false); }
    if (m_entry != NULL)
    {
        m_entry->clearLabels();
        m_entry->addLabel(_("Free entry"));
        m_entry->addLabel(_("Staked entry"));
        m_entry->setValue(0);
    }
    if (m_time_target != NULL) m_time_target->setActive(false);
    if (m_stake != NULL) m_stake->setActive(false);
    if (m_laps != NULL) { m_laps->setRange(4,4); m_laps->setValue(4); m_laps->setActive(false); }
    if (m_is_public != NULL) m_is_public->setState(true);
    if (m_auto_start != NULL) m_auto_start->setState(false);
    refreshPreview();
}   // loadedFromFile

// ---------------------------------------------------------------------------
void MultiplayerLobby::beforeAddingWidget()
{
    if (m_rooms != NULL)
    {
        m_rooms->clearColumns();
        m_rooms->addColumn(_("Room"), 4);
        m_rooms->addColumn(_("Track"), 3);
        m_rooms->addColumn(_("Seats"), 2);
    }
    if (m_roster != NULL)
    {
        m_roster->clearColumns();
        m_roster->addColumn(_("Racer"), 3);
        m_roster->addColumn(_("Kart"), 3);
        m_roster->addColumn(_("Status"), 2);
    }
    if (m_result_list != NULL)
    {
        m_result_list->clearColumns();
        m_result_list->addColumn(_("Pos"), 1);
        m_result_list->addColumn(_("Racer"), 4);
        m_result_list->addColumn(_("Time"), 2);
    }
}   // beforeAddingWidget

// ---------------------------------------------------------------------------
void MultiplayerLobby::init()
{
    applyWhiteText();
    ensureRoomNameListener();

    // The ribbon needs its final geometry, which is only available here.
    if (m_karts != NULL && !m_kart_ids.empty()) m_karts->updateItemDisplay();
    if (m_track_grid != NULL && !m_track_ids.empty())
    {
        m_track_grid->updateItemDisplay();
        // Only seed the wizard once; resuming here (e.g. after backing out of
        // the kart picker) must keep the host's track choice.
        if (!m_create_defaults_applied && !m_initial_track.empty())
            m_track_grid->setSelection(m_initial_track,
                PLAYER_ID_GAME_MASTER, false);
    }
    if (m_gamemode != NULL && !m_gamemode->getItems().empty())
    {
        m_gamemode->updateItemDisplay();
        if (!m_create_defaults_applied)
            m_gamemode->setSelection("race", PLAYER_ID_GAME_MASTER, false);
    }
    m_create_defaults_applied = true;
    refreshKartLocks();

    // Active Rooms status/selection icons. The bank is owned by this screen
    // and handed to the list only after the widget has been added.
    if (m_rooms != NULL && m_room_icons == NULL)
    {
        static const char* room_icons[] =
        {
            "room_status_waiting.png",
            "room_status_available.png",
            "room_status_full.png",
            "room_arrow.png"
        };
        m_room_icons = new irr::gui::STKModifiedSpriteBank(GUIEngine::getGUIEnv());
        // STK list icons scale from font height times texture width; normalize
        // for 128px status art before applying the card scale below.
        m_room_icons->setScale(1.0f / 72.0f);
        m_room_icons->setTargetIconSize(128, 128);
        for (unsigned int i = 0; i < 4; i++)
        {
            irr::video::ITexture* tex = irr_driver->getTexture(
                file_manager->getAsset(FileManager::GUI_ICON, room_icons[i]));
            if (tex == NULL)
                tex = irr_driver->getTexture(file_manager->getAsset(
                    FileManager::GUI_ICON, "main_help.png"));
            m_room_icons->addTextureAsSprite(tex);
        }
        m_rooms->setIcons(m_room_icons, 1.8f);
    }

    // Resume on the lobby view when the kart picker handed control back here;
    // otherwise start on the multiplayer landing.
    const View initial_view = m_resume_view;
    m_resume_view = VIEW_LANDING;
    setView(initial_view);
    m_pending = PENDING_NONE;
    const std::string invite = MultiplayerBridge::getInviteCode();
    if (!invite.empty() && m_code != NULL && m_code->getText().empty())
        m_code->setText(StringUtils::toWString(invite));
    MultiplayerBridge::uiBrowse();
    refreshUi();
}   // init

// ---------------------------------------------------------------------------
void MultiplayerLobby::tearDown()
{
    if (m_rooms != NULL && m_room_icons != NULL) m_rooms->setIcons(NULL);
    delete m_room_icons;
    m_room_icons = NULL;
    restoreTextColors();
    Screen::tearDown();
}   // tearDown

// ---------------------------------------------------------------------------
void MultiplayerLobby::setView(View view)
{
    m_view = view;
    // Leaving the create/lobby flow cancels any pending create/join action so
    // a later kart confirm cannot fire a stale one.
    if (view == VIEW_LANDING) m_pending = PENDING_NONE;
    for (int i = 0; i < 6; i++)
    {
        if (m_views[i] == NULL) continue;
        m_views[i]->setVisible(i == (int)view);
        m_views[i]->setActive(i == (int)view);
    }
    if (view == VIEW_CREATE)
    {
        const bool lap_trial = modeIsLapTrial();
        if (m_time_target != NULL) m_time_target->setActive(lap_trial);
        if (m_laps != NULL) { m_laps->setRange(4,4); m_laps->setValue(4); m_laps->setActive(false); }
    }
    // Some labels are shown/hidden by periodic refresh code. Re-sync their
    // visibility with the active view so e.g. browse details cannot linger on
    // top of the lobby after the view switches.
    updateRoomSelection();
    m_focus_rooms = (view == VIEW_BROWSE);
}   // setView

// ---------------------------------------------------------------------------
void MultiplayerLobby::setStatus(const std::string& text)
{
    m_last_status = text;
    if (m_landing_status != NULL)
        m_landing_status->setText(StringUtils::toWString(text), false);
    if (m_create_status != NULL)
        m_create_status->setText(StringUtils::toWString(text), false);
    if (m_kart_status != NULL)
        m_kart_status->setText(StringUtils::toWString(text), false);
}   // setStatus

// ---------------------------------------------------------------------------
std::string MultiplayerLobby::enteredRoomName() const
{
    if (m_room_name == NULL) return std::string();
    const irr::core::stringw wtext = m_room_name->getText();
    const std::string u8 = StringUtils::wideToUtf8(wtext);
    return trimmedRoomName(u8);
}   // enteredRoomName

// ---------------------------------------------------------------------------
void MultiplayerLobby::setRoomName(const std::string& name)
{
    if (m_room_name == NULL) return;
    m_room_name->setText(StringUtils::toWString(name));
}   // setRoomName

// ---------------------------------------------------------------------------
std::string MultiplayerLobby::playerName() const
{
    std::string name = m_name != NULL
        ? StringUtils::wideToUtf8(m_name->getText()) : std::string();
    if (name.empty())
    {
        // The signed-in nickname is applied to the local profile at startup.
        // Fall back to it so the racer name is adopted even when the textbox
        // has not been filled in yet.
        name = NightBridge::connectedAccount();
        if (name.empty())
        {
            PlayerProfile* profile = PlayerManager::getCurrentPlayer();
            if (profile != NULL) name = StringUtils::wideToUtf8(profile->getName());
        }
    }
    if (name.empty()) name = "RACER";
    return name;
}   // playerName

// ---------------------------------------------------------------------------
std::string MultiplayerLobby::identity() const
{
    std::string id = NightBridge::connectedAccount();
    return id.empty() ? playerName() : id;
}   // identity

// ---------------------------------------------------------------------------
std::string MultiplayerLobby::selectedTrackId()
{
    if (m_track_grid != NULL)
    {
        const std::string id =
            m_track_grid->getSelectionIDString(PLAYER_ID_GAME_MASTER);
        if (!id.empty() && id != GUIEngine::RibbonWidget::NO_ITEM_ID)
            return id;
    }
    return "ravenbridge_mansion";
}   // selectedTrackId

// ---------------------------------------------------------------------------
std::string MultiplayerLobby::selectedQuality()
{
    // Only the low texture tier ships with the web build, so every room is
    // created on that pack. The difficulty ribbon is a local gameplay
    // preference, not a pack selector.
    return "low";
}   // selectedQuality

// ---------------------------------------------------------------------------
std::string MultiplayerLobby::selectedMode()
{
    if (m_gamemode != NULL)
    {
        const std::string id =
            m_gamemode->getSelectionIDString(PLAYER_ID_GAME_MASTER);
        if (id == "lap_trial") return "lap_trial";
    }
    return "race";
}   // selectedMode

// ---------------------------------------------------------------------------
bool MultiplayerLobby::modeIsLapTrial()
{
    return selectedMode() == "lap_trial";
}   // modeIsLapTrial

// ---------------------------------------------------------------------------
void MultiplayerLobby::refreshPreview()
{
    if (m_lobby_preview == NULL || track_manager == NULL) return;
    const Track* track = track_manager->getTrack(selectedTrackId());
    if (track == NULL) return;
    m_lobby_preview->setImage(track->getScreenshotFile(),
        GUIEngine::IconButtonWidget::ICON_PATH_TYPE_ABSOLUTE);
}   // refreshPreview

// ---------------------------------------------------------------------------
void MultiplayerLobby::refreshKartLocks()
{
    // Karts are cosmetic and every kart is selectable. There are no
    // entitlements to check, so this screen never rebuilds the ribbon with
    // lock badges.
}   // refreshKartLocks

// ---------------------------------------------------------------------------
void MultiplayerLobby::refreshBrowser()
{
    std::string blob;
    if (!MultiplayerBridge::pollBrowserUi(blob)) return;

    std::vector<std::string> lines;
    std::istringstream in(blob);
    std::string line;
    while (std::getline(in, line)) lines.push_back(line);
    if (lines.empty()) return;

    if (m_browse_status != NULL)
        m_browse_status->setText(StringUtils::toWString(lines[0]), false);

    // Remember the highlighted room across silent refreshes so seat counts can
    // change without yanking the selection away from the player.
    std::string selected_code;
    if (m_rooms != NULL)
    {
        const int selected = m_rooms->getSelectionID();
        if (selected >= 0 && selected < (int)m_room_codes.size())
            selected_code = m_room_codes[selected];
    }

    m_room_codes.clear();
    m_room_details.clear();
    m_room_joinable.clear();

    if (m_rooms == NULL) return;
    m_rooms->clear();

    int selected_index = -1;
    int first_joinable = -1;
    for (size_t i = 1; i < lines.size(); i++)
    {
        std::vector<std::string> f;
        std::istringstream cells(lines[i]);
        std::string cell;
        while (std::getline(cells, cell, '|')) f.push_back(cell);
        if (f.size() < 10) continue;

        const std::string& code = f[0];
        const std::string& name = f[1];
        const std::string& host = f[2];
        const std::string& track = f[3];
        const std::string& quality = f[4];
        const int players = atoi(f[5].c_str());
        const int max_players = atoi(f[6].c_str());
        const std::string& laps = f[7];
        const std::string& phase = f[8];
        // f[9] is the public flag; the Worker already filters private rooms.

        const bool full = phase == "FULL" ||
            (max_players > 0 && players >= max_players);
        if (full || (phase != "CREATED" && phase != "WAITING")) continue;
        (void)quality;
        const std::string status = (phase == "CREATED" ? "Available" : "Waiting");
        // Full rooms are filtered out above, so every visible card gets the
        // green "open" dot in the pill regardless of the Worker's phase name.
        const int status_icon = ROOM_ICON_WAITING;
        const std::string seats = StringUtils::toString(players) + " / " +
            StringUtils::toString(max_players);

        const int index = (int)m_room_codes.size();
        if (code == selected_code) selected_index = index;
        if (first_joinable < 0) first_joinable = index;

        m_room_codes.push_back(code);
        m_room_joinable.push_back(1);
        m_room_details.push_back(std::string("Room: ") + name +
            "\nHost: " + host +
            "\nTrack: " + track +
            "\nSeats: " + seats +
            "\nLaps: " + laps +
            "\nStatus: " + status +
            "\nCode: " + code);

        m_rooms->addItem(code, {
            GUIEngine::ListWidget::ListCell(
                StringUtils::toWString(name),
                status_icon, 5, false),
            GUIEngine::ListWidget::ListCell(StringUtils::toWString(track), -1, 4, false),
            GUIEngine::ListWidget::ListCell(StringUtils::toWString(seats), -1, 2, true),
        });
    }

    if (selected_index < 0)
        selected_index = first_joinable >= 0 ? first_joinable :
            (m_room_codes.empty() ? -1 : 0);
    m_rooms->setSelectionID(selected_index);
    updateRoomSelection();
}   // refreshBrowser

// ---------------------------------------------------------------------------
void MultiplayerLobby::updateRoomSelection()
{
    const int selected = m_rooms != NULL ? m_rooms->getSelectionID() : -1;
    const bool has_room = selected >= 0 &&
        selected < (int)m_room_details.size();
    m_last_room_selection = selected;

    if (m_browse_detail != NULL)
    {
        // refreshBrowser() runs continuously, so this must not force the
        // detail label visible while another sub-view is showing. That would
        // paint the room details on top of the landing/create/lobby screens.
        const bool show_detail = has_room && m_view == VIEW_BROWSE;
        m_browse_detail->setVisible(show_detail);
        if (has_room)
            m_browse_detail->setText(StringUtils::toWString(
                m_room_details[selected]), false);
    }
    if (m_browse_empty_icon != NULL)
        m_browse_empty_icon->setVisible(!has_room && m_view == VIEW_BROWSE);
    if (m_browse_empty_title != NULL)
        m_browse_empty_title->setVisible(!has_room && m_view == VIEW_BROWSE);
    if (m_browse_empty_hint != NULL)
        m_browse_empty_hint->setVisible(!has_room && m_view == VIEW_BROWSE);

    GUIEngine::ButtonWidget* join =
        getWidget<GUIEngine::ButtonWidget>("browse_join");
    if (join != NULL)
        join->setActive(has_room && m_room_joinable[selected] != 0);
}   // updateRoomSelection

// ---------------------------------------------------------------------------
void MultiplayerLobby::refreshUi()
{
    std::string blob;
    if (!MultiplayerBridge::pollRoomUi(blob)) return;

    std::vector<std::string> lines;
    std::istringstream in(blob);
    std::string line;
    while (std::getline(in, line)) lines.push_back(line);
    if (lines.size() < 16) return;

    const std::string& status = lines[0];
    const std::string& code = lines[1];
    const std::string& room_name = lines[2];
    const std::string& host = lines[3];
    const std::string& track = lines[4];
    const std::string& quality = lines[5];
    const int laps = atoi(lines[6].c_str());
    const std::string& phase = lines[7];
    const bool in_room = lines[8] == "1";
    const bool is_host = lines[9] == "1";
    const int max_players = atoi(lines[11].c_str());
    const int countdown = atoi(lines[13].c_str());
    const std::string& results = lines[14];

    std::string mode = "race";
    int time_target = 0;
    int stake_usdc = 0;
    std::string settlement;
    {
        std::vector<std::string> meta;
        std::istringstream meta_in(lines[15]);
        std::string field;
        while (std::getline(meta_in, field, '|')) meta.push_back(field);
        if (meta.size() > 0 && !meta[0].empty()) mode = meta[0];
        if (meta.size() > 1) time_target = atoi(meta[1].c_str());
        if (meta.size() > 2) stake_usdc = atoi(meta[2].c_str());
        if (meta.size() > 3) settlement = meta[3];
    }
    const bool lap_trial = (mode == "lap_trial" || mode == "laps");

    setStatus(status);
    if (m_room_status != NULL)
        m_room_status->setText(StringUtils::toWString(status), false);
    if (m_room_title != NULL)
        m_room_title->setText(StringUtils::toWString(
            room_name.empty() ? std::string("Multiplayer Room") : room_name), false);
    if (m_room_code != NULL)
        m_room_code->setText(StringUtils::toWString(
            code.empty() ? std::string("Room code: ----") : std::string("Room code: ") + code), false);

    // Track is published as an ident; show the human-readable track name.
    irr::core::stringw track_title = StringUtils::toWString(track);
    if (track_manager != NULL)
    {
        const Track* t = track_manager->getTrack(track);
        if (t != NULL) track_title = t->getName();
    }
    if (m_track_info != NULL)
        m_track_info->setText(_("Track: %s", track_title.c_str()), false);
    if (m_host_info != NULL)
        m_host_info->setText(
            _("Host: %s", StringUtils::toWString(host).c_str()), false);
    if (m_laps_info != NULL) { if (lap_trial) m_laps_info->setText(_("Lap Trial: %d min", time_target / 60), false); else m_laps_info->setText(_("Laps: 4"), false); }
    // Pack and stake are intentionally left out of the room details. A settled
    // pot is still reported in the status line.
    (void)quality;
    (void)stake_usdc;
    if (!settlement.empty() && m_room_status != NULL)
        m_room_status->setText(StringUtils::toWString(
            status + "  -  " + settlement), false);
    if (m_countdown != NULL)
    {
        m_countdown->setText(countdown > 0
            ? StringUtils::toWString("Starting in " + StringUtils::toString(countdown))
            : L"", false);
    }

    if (in_room)
    {
        // Only jump to results on the transition; the player can then choose
        // "Back to lobby" without being pulled back here on the next poll.
        if (phase == "RESULTS" && m_last_phase != "RESULTS" && m_view != VIEW_RESULTS)
            setView(VIEW_RESULTS);
        else if (m_view != VIEW_LOBBY && m_view != VIEW_RESULTS)
            setView(VIEW_LOBBY);
    }
    m_last_in_room = in_room;
    m_last_phase = phase;

    // Match the grid to the host's current track selection.
    if (m_track_grid != NULL && !m_track_ids.empty())
        m_track_grid->setSelection(track, PLAYER_ID_GAME_MASTER, false);
    if (m_laps != NULL && laps >= 1 && laps <= 9) m_laps->setValue(laps);
    refreshPreview();

    // Button activation is driven by widget names so hidden views can never
    // receive focus.
    const bool can_ready = in_room && (phase == "WAITING" || phase == "FULL");
    const auto set_button = [this](const char* id, bool active)
    {
        GUIEngine::ButtonWidget* button =
            getWidget<GUIEngine::ButtonWidget>(id);
        if (button != NULL) button->setActive(active);
    };
    set_button("ready", can_ready);
    set_button("start", in_room && is_host && can_ready);
    set_button("close_room", in_room && is_host);
    set_button("change_track", in_room && is_host && can_ready);
    set_button("copy_code", in_room);
    set_button("results_rematch", in_room && is_host && phase == "RESULTS");

    if (m_roster != NULL)
    {
        m_roster->clear();
        int occupied = 0;
        for (size_t i = 16; i < lines.size(); i++)
        {
            if (lines[i].empty()) continue;
            occupied++;
            std::vector<std::string> f;
            std::istringstream cells(lines[i]);
            std::string cell;
            while (std::getline(cells, cell, '|')) f.push_back(cell);
            std::string name = f.size() > 1 ? f[1] : "?";
            if (f.size() > 2 && f[2] == "HOST") name += " (HOST)";
            std::string kart = f.size() > 4 ? f[4] : "";
            if (!kart.empty() && kart_properties_manager != NULL)
            {
                const KartProperties* kp =
                    kart_properties_manager->getKart(kart);
                if (kp != NULL) kart = StringUtils::wideToUtf8(kp->getName());
            }
            std::string state = f.size() > 3 && !f[3].empty() ? f[3] : "";
            if (f.size() > 5 && f[5] == "OFFLINE") state += " OFFLINE";
            m_roster->addItem(StringUtils::toString(i), {
                GUIEngine::ListWidget::ListCell(StringUtils::toWString(name), -1, 3, false),
                GUIEngine::ListWidget::ListCell(StringUtils::toWString(kart), -1, 3, false),
                GUIEngine::ListWidget::ListCell(StringUtils::toWString(state), -1, 2, false),
            });
        }
        if (max_players > 0)
        {
            for (int i = occupied; i < max_players; i++)
            {
                m_roster->addItem("empty" + StringUtils::toString(i), {
                    GUIEngine::ListWidget::ListCell(L"Open seat", -1, 3, false),
                    GUIEngine::ListWidget::ListCell(L"-", -1, 3, false),
                    GUIEngine::ListWidget::ListCell(L"AVAILABLE", -1, 2, false),
                });
            }
        }
    }

    if (m_result_list != NULL && !results.empty())
    {
        m_result_list->clear();
        int position = 1;
        std::istringstream all(results);
        std::string entry;
        while (std::getline(all, entry, ','))
        {
            std::vector<std::string> f;
            std::istringstream parts(entry);
            std::string part;
            while (std::getline(parts, part, ':')) f.push_back(part);
            if (f.size() < 3) continue;
            std::string time_text = f[2] + " s";
            if (mode == "lap_trial" && f.size() > 3 && !f[3].empty())
                time_text = f[3] + " laps";
            m_result_list->addItem(f[0], {
                GUIEngine::ListWidget::ListCell(
                    StringUtils::toWString(StringUtils::toString(position++)), -1, 1, false),
                GUIEngine::ListWidget::ListCell(StringUtils::toWString(f[1]), -1, 4, false),
                GUIEngine::ListWidget::ListCell(StringUtils::toWString(time_text), -1, 2, false),
            });
        }
    }
}   // refreshUi

// ---------------------------------------------------------------------------
void MultiplayerLobby::onUpdate(float dt)
{
    (void)dt;
    ensureRoomNameListener();
    refreshBrowser();
    refreshUi();
    refreshKartLocks();
    if (m_view == VIEW_BROWSE && m_focus_rooms && m_rooms != NULL &&
        m_rooms->getItemCount() > 0)
    {
        m_rooms->setFocusForPlayer(PLAYER_ID_GAME_MASTER);
        m_focus_rooms = false;
    }
    // List selection changes do not raise a screen callback, so poll the
    // selected row here to keep the right-hand detail panel in sync while the
    // player arrows or clicks through the room cards.
    if (m_view == VIEW_BROWSE && m_rooms != NULL &&
        m_rooms->getSelectionID() != m_last_room_selection)
    {
        updateRoomSelection();
    }
    if (m_view == VIEW_KART && m_karts != NULL && m_kart_status != NULL)
    {
        const irr::core::stringw selected = m_karts->getSelectionText(PLAYER_ID_GAME_MASTER);
        if (!selected.empty())
        {
            const irr::core::stringw text = _("Selected: %s", selected.c_str());
            if (m_kart_status->getText() != text)
                m_kart_status->setText(text, false);
        }
    }
}   // onUpdate

// ---------------------------------------------------------------------------
void MultiplayerLobby::chooseKartThen(Pending action, const std::string& code)
{
    m_pending = action;
    m_pending_code = code;
    // Capture the create form now: pushing the kart picker clears the Irrlicht
    // GUI, which nulls every lobby widget element. Reading them afterwards
    // would dereference a null element and crash the wasm module.
    capturePendingRoom();
    // If the host backs out of the picker, resume on the view that launched it
    // (the create form) instead of dropping back to the multiplayer landing.
    m_resume_view = m_view;
    refreshKartLocks();
    // Kart choice now runs through the singleplayer-style kart picker. The
    // lobby's own kart view (and its "pick a kart, then confirm" step) is no
    // longer part of the flow; after the picker confirms we continue with the
    // auto/default kart.
    MultiplayerKartSelection* selection = MultiplayerKartSelection::getShared();
    selection->setMultiplayer(false);
    selection->setFromOverworld(false);
    selection->push();
}   // chooseKartThen

// ---------------------------------------------------------------------------
void MultiplayerLobby::capturePendingRoom()
{
    // Only call while the lobby screen is the current one: these widgets have
    // live Irrlicht elements only then.
    m_pending_room.room_name   = enteredRoomName();
    m_pending_room.player_name = playerName();
    m_pending_room.identity    = identity();
    m_pending_room.track       = selectedTrackId();
    m_pending_room.quality     = selectedQuality();
    m_pending_room.mode        = selectedMode();
    m_pending_room.laps = 4;
    m_pending_room.seats       = m_seats != NULL ? seatsValue(m_seats->getValue()) : 4;
    const bool lap_trial       = m_pending_room.mode == "lap_trial";
    m_pending_room.time_target =
        (m_time_target != NULL && lap_trial)
            ? (m_time_target->getValue() + 1) * 60 : 0;
    m_pending_room.stake_usdc = 0;
    m_pending_room.is_public   = m_is_public == NULL || m_is_public->getState();
    m_pending_room.auto_start  =
        m_auto_start != NULL && m_auto_start->getState();
    const bool entry_on        = m_entry != NULL && m_entry->getValue() == 1;
    m_pending_room.entry       =
        (entry_on || m_pending_room.stake_usdc > 0) ? "staked" : "free";
}   // capturePendingRoom

// ---------------------------------------------------------------------------
void MultiplayerLobby::proceedAfterKartChoice(const std::string& kart)
{
    MultiplayerBridge::uiSetKart(kart);

    const Pending action = m_pending;
    m_pending = PENDING_NONE;
    const PendingRoom room = m_pending_room;
    bool dispatched = true;
    bool need_step0 = false;

    switch (action)
    {
        case PENDING_CREATE:
        {
            if (room.room_name.empty())
            {
                dispatched = false;
                need_step0 = true;
                break;
            }
            MultiplayerBridge::uiCreateRoom(
                room.player_name, room.room_name, room.is_public, room.seats,
                room.track, room.quality, room.laps, room.auto_start,
                kart, room.identity, room.mode, room.time_target,
                room.stake_usdc, room.entry);
            break;
        }
        case PENDING_JOIN:
            MultiplayerBridge::uiJoinRoom(m_pending_code, room.player_name,
                room.quality, room.identity, room.entry);
            break;
        case PENDING_QUICK_JOIN:
            MultiplayerBridge::uiQuickJoin(room.player_name, room.quality,
                room.identity, room.entry);
            break;
        default:
            break;
    }

    // The picker is its own screen. Bring the lobby back to the top so the
    // host lands on the room panel (or back on the create form if validation
    // failed) instead of being stranded on the kart screen. Do this before
    // touching any lobby widget, since switching back recreates their
    // Irrlicht elements.
    if (GUIEngine::getCurrentScreen() != this)
    {
        m_resume_view = m_view;
        if (GUIEngine::getCurrentScreen() ==
            MultiplayerKartSelection::getShared())
        {
            StateManager::get()->popMenu();
        }
        else
        {
            StateManager::get()->replaceTopMostScreen(this, GUIEngine::MENU);
        }
    }

    if (need_step0)
    {
        setView(VIEW_CREATE);
        setCreateStep(0);
        setStatus("Enter a room name before creating.");
        return;
    }
    if (dispatched) setView(VIEW_LOBBY);
}   // proceedAfterKartChoice

// ---------------------------------------------------------------------------
void MultiplayerLobby::setCreateStep(int step)
{
    if (step < 0) step = 0;
    if (step > 2) step = 2;
    m_create_step = step;

    const auto setW = [](GUIEngine::Widget* w, bool v)
    {
        if (w == NULL) return;
        w->setVisible(v);
        w->setActive(v);
    };
    const bool in_create = (m_view == VIEW_CREATE);
    const bool lap_trial = modeIsLapTrial();

    // Shared create-screen chrome.
    setW(m_create_status, in_create);
    setW(getWidget<GUIEngine::ButtonWidget>("create_back"), in_create);
    // One wizard step at a time; the panels mirror the singleplayer setup
    // screens (room form, track grid, difficulty + gamemode ribbons).
    for (int i = 0; i < 3; i++)
        setW(m_create_steps[i], in_create && i == step);

    // Mode-dependent fields only matter on the last step (time target for lap trial).
    setW(m_time_target, in_create && step == 2 && lap_trial);
    if (m_laps != NULL) m_laps->setActive(false);
    if (m_stake != NULL) m_stake->setActive(false);

    if (m_create_step_label != NULL)
    {
        const irr::core::stringw text = step == 0
            ? _("Room name")
            : (step == 1 ? _("Choose a track")
                         : _("Mode"));
        m_create_step_label->setText(text, false);
    }

    if (m_create_next != NULL)
    {
        m_create_next->setVisible(true);
        if (step == 0) { m_create_next->setText(_("Next")); m_create_next->setActive(true); }
        else if (step == 1) { m_create_next->setText(_("Next")); m_create_next->setActive(true); }
        else { m_create_next->setText(_("Next")); m_create_next->setActive(false); } // mode click proceeds to kart
    }

    if (step == 0) setStatus("");
    else if (step == 1) setStatus("");
    else if (step == 2) setStatus("");
}   // setCreateStep

// ---------------------------------------------------------------------------
void MultiplayerLobby::onKartPickerCancelled()
{
    const Pending pending = m_pending;
    m_pending = PENDING_NONE;
    m_pending_code.clear();
    if (pending == PENDING_CREATE)
    {
        setView(VIEW_CREATE);
        setCreateStep(2);
    }
    else
    {
        setView(m_last_in_room ? VIEW_LOBBY : VIEW_LANDING);
    }
}   // onKartPickerCancelled

// ---------------------------------------------------------------------------
void MultiplayerLobby::runPending()
{
    capturePendingRoom();
    std::string kart = m_karts != NULL
        ? m_karts->getSelectionIDString(PLAYER_ID_GAME_MASTER) : std::string();
    if (kart.empty())
    {
        setStatus("Pick a kart before continuing.");
        return;
    }
    proceedAfterKartChoice(kart);
}   // runPending

// ---------------------------------------------------------------------------
void MultiplayerLobby::ensureRoomNameListener()
{
    if (m_room_name == NULL) return;
    irr::gui::IGUIElement* element = m_room_name->getIrrlichtElement();
    if (element == NULL)
    {
        // The screen was torn down (or not added yet); the next add() will
        // create a fresh edit box that needs its own listener.
        m_room_name_element = NULL;
        return;
    }
    if (element == m_room_name_element) return;
    m_room_name->addListener(this);
    m_room_name_element = element;
}   // ensureRoomNameListener

// ---------------------------------------------------------------------------
void MultiplayerLobby::onTextUpdated()
{
    // The room name is free text, so typing must not advance the wizard on the
    // first keystroke. Advancing happens on Enter (see onEnterPressed) or the
    // Next button.
}   // onTextUpdated

// ---------------------------------------------------------------------------
bool MultiplayerLobby::onEnterPressed(const irr::core::stringw& /*text*/)
{
    // Click-and-go room-name step: Enter moves straight to the track panel.
    // Return false so the edit box keeps the typed name (returning true would
    // clear it and the room would be created without a name).
    if (m_view == VIEW_CREATE && m_create_step == 0 &&
        !enteredRoomName().empty())
    {
        setCreateStep(1);
    }
    return false;
}   // onEnterPressed

// ---------------------------------------------------------------------------
void MultiplayerLobby::eventCallback(GUIEngine::Widget* /*widget*/,
                                     const std::string& name,
                                     const int /*playerID*/)
{
    if (name == "back")
    {
        if (m_view != VIEW_LANDING)
        {
            if (m_view == VIEW_LOBBY || m_view == VIEW_RESULTS) MultiplayerBridge::uiLeaveRoom();
            setView(VIEW_LANDING);
        }
        else
        {
            MultiplayerBridge::uiLeaveRoom();
            StateManager::get()->popMenu();
        }
    }
    else if (name == "create_room")
    {
        // Landing action opens the room configuration wizard. Step 0: the room
        // name. Nothing is prefilled on the host's behalf.
        setView(VIEW_CREATE);
        setCreateStep(0);
    }
    else if (name == "create_next")
    {
        if (m_view != VIEW_CREATE) return;
        if (m_create_step == 0)
        {
            if (enteredRoomName().empty())
            {
                setStatus("Enter a room name before continuing.");
            }
            else
            {
                setCreateStep(1);
            }
        }
        else if (m_create_step == 1)
        {
            if (selectedTrackId().empty())
            {
                setStatus("Pick a track first.");
                return;
            }
            setCreateStep(2);
        }
        // step 2: mode click already proceeds; Next could be no-op or proceed if valid
    }
    else if (name == "create_back")
    {
        // Step backwards through the create wizard; step 0 falls back to the
        // multiplayer landing.
        if (m_create_step > 0)
        {
            m_create_step--;
            setCreateStep(m_create_step);
        }
        else
        {
            setView(VIEW_LANDING);
        }
    }
    else if (name == "browse_rooms")
    {
        setView(VIEW_BROWSE);
        MultiplayerBridge::uiBrowse();
    }
    else if (name == "browse_refresh")
    {
        MultiplayerBridge::uiBrowse();
    }
    else if (name == "rooms")
    {
        updateRoomSelection();
    }
    else if (name == "browse_join")
    {
        const int selected = m_rooms != NULL ? m_rooms->getSelectionID() : -1;
        if (selected < 0 || selected >= (int)m_room_joinable.size() ||
            !m_room_joinable[selected])
        {
            setStatus("That room is full or no longer joinable.");
            return;
        }
        std::string code = m_rooms != NULL ? m_rooms->getSelectionInternalName() : std::string();
        if (code.empty() && m_code != NULL)
            code = StringUtils::wideToUtf8(m_code->getText());
        if (code.empty()) { setStatus("Select an open room first."); return; }
        chooseKartThen(PENDING_JOIN, code);
    }
    else if (name == "quick_join")
    {
        chooseKartThen(PENDING_QUICK_JOIN);
    }
    else if (name == "join_code")
    {
        std::string code = m_code != NULL ? StringUtils::wideToUtf8(m_code->getText()) : std::string();
        if (code.empty()) { setStatus("Enter a room code first."); return; }
        chooseKartThen(PENDING_JOIN, code);
    }
    else if (name == "kart_back")
    {
        // Returning from the kart picker during room creation keeps the
        // wizard config and lands back on the mode/difficulty panel.
        const Pending pending = m_pending;
        m_pending = PENDING_NONE;
        m_pending_code.clear();
        if (pending == PENDING_CREATE)
        {
            setView(VIEW_CREATE);
            setCreateStep(2);
        }
        else
        {
            setView(m_last_in_room ? VIEW_LOBBY : VIEW_LANDING);
        }
    }
    else if (name == "kart_confirm")
    {
        runPending();
    }
    else if (name == "ready")
    {
        MultiplayerBridge::uiSetReady();
    }
    else if (name == "start")
    {
        MultiplayerBridge::uiStartRace();
    }
    else if (name == "results_rematch")
    {
        MultiplayerBridge::uiRematch();
    }
    else if (name == "close_room")
    {
        MultiplayerBridge::uiCloseRoom();
    }
    else if (name == "leave_room" || name == "results_landing")
    {
        MultiplayerBridge::uiLeaveRoom();
        setView(VIEW_LANDING);
        MultiplayerBridge::uiBrowse();
    }
    else if (name == "results_lobby")
    {
        setView(VIEW_LOBBY);
    }
    else if (name == "copy_code")
    {
        MultiplayerBridge::uiCopyCode();
    }
    else if (name == "change_track")
    {
        MultiplayerBridge::uiSetTrack(selectedTrackId(),
            4);
    }
    else if (name == "tracks")
    {
        refreshPreview();
        // Click a track to move on to mode/difficulty — no submit button.
        if (m_create_step == 1) setCreateStep(2);
    }
    else if (name == "difficulty")
    {
        // Mirrors the singleplayer setup screen: remember the local
        // difficulty. Room texture quality stays on the shipped pack.
        if (m_difficulty != NULL)
        {
            const RaceManager::Difficulty difficulty =
                RaceManager::convertDifficulty(
                    m_difficulty->getSelectionIDString(PLAYER_ID_GAME_MASTER));
            UserConfigParams::m_difficulty = difficulty;
            RaceManager::get()->setDifficulty(difficulty);
        }
    }
    else if (name == "gamemode")
    {
        const bool lap_trial = modeIsLapTrial();
        if (m_time_target != NULL) m_time_target->setActive(lap_trial);
        if (m_laps != NULL) { m_laps->setRange(4,4); m_laps->setValue(4); m_laps->setActive(false); }
        // Click a game mode to proceed to kart selection — no submit button.
        if (m_create_step == 2) chooseKartThen(PENDING_CREATE);
    }
    else if (name == "entry")
    {
        const bool staked = m_entry != NULL && m_entry->getValue() == 1;
        if (m_stake != NULL)
        {
            m_stake->setActive(staked);
            if (staked && m_stake->getValue() == 0) m_stake->setValue(1);
            // Switching back to a free entry must clear the stake too,
            // otherwise the room would still be treated as staked.
            if (!staked) m_stake->setValue(0);
        }
    }
}   // eventCallback

// ---------------------------------------------------------------------------
#ifdef __EMSCRIPTEN__
/** Test/bridge hook: run a button handler without a trusted mouse click. */
extern "C" void EMSCRIPTEN_KEEPALIVE solrallyMpLobbyAction(int action)
{
    static const char* names[] = {
        "create_room", "browse_rooms", "quick_join", "join_code", "create_next",
        "kart_confirm", "ready", "start", "rematch", "close_room", "leave_room",
        "browse_join", "browse_refresh", "back", "change_track", "results_rematch",
        "copy_code", "share_link", "kart_back", "results_lobby", "results_landing"
    };
    if (action < 0 || action >= (int)(sizeof(names) / sizeof(names[0]))) return;
    MultiplayerLobby::getShared()->eventCallback(NULL, names[action], 0);
}   // solrallyMpLobbyAction
#endif
