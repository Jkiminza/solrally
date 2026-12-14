// Online kart picker: after the normal kart commit, publish the choice and
// open the room lobby instead of RaceSetupScreen.

#include "states_screens/multiplayer_kart_selection.hpp"

#include "config/user_config.hpp"
#include "guiengine/widgets/dynamic_ribbon_widget.hpp"
#include "input/device_manager.hpp"
#include "input/input_manager.hpp"
#include "input/keyboard_device.hpp"
#include "states_screens/multiplayer_lobby.hpp"
#include "states_screens/multiplayer_room.hpp"
#include "states_screens/state_manager.hpp"
#include "utils/multiplayer_bridge.hpp"

using namespace GUIEngine;

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#endif

MultiplayerKartSelection* MultiplayerKartSelection::s_instance = NULL;

// ---------------------------------------------------------------------------
MultiplayerKartSelection::MultiplayerKartSelection()
{
    GUIEngine::addScreenToList(this);
    s_instance = this;
}   // MultiplayerKartSelection

// ---------------------------------------------------------------------------
void MultiplayerKartSelection::init()
{
    OfflineKartSelectionScreen::init();

    // The stock init only creates a PlayerKartWidget when a usable input
    // device exists and NetworkConfig is not in networking mode. The web
    // build drives the picker from mouse/touch and bridge hooks, so make sure
    // the local player is always present; otherwise the ribbon is empty and a
    // confirm click indexes an empty m_kart_widgets vector.
    if (m_kart_widgets.empty())
    {
        InputDevice* device =
            input_manager->getDeviceManager()->getLatestUsedDevice();
        if (device == NULL &&
            input_manager->getDeviceManager()->getKeyboardAmount() > 0)
        {
            device = input_manager->getDeviceManager()->getKeyboard(0);
        }
        if (device != NULL)
        {
            StateManager::get()->resetActivePlayers();
            joinPlayer(device, NULL);
            DynamicRibbonWidget* w = getWidget<DynamicRibbonWidget>("karts");
            if (w != NULL)
            {
                w->updateItemDisplay();
                if (!w->setSelection(UserConfigParams::m_default_kart, 0, true))
                    w->setSelection(0, 0, true);
            }
        }
    }
}   // init

// ---------------------------------------------------------------------------
bool MultiplayerKartSelection::onEscapePressed()
{
    MultiplayerLobby* lobby = MultiplayerLobby::getShared();
    if (lobby != NULL)
    {
        lobby->onKartPickerCancelled();
        // Pop back to lobby screen
        if (GUIEngine::getCurrentScreen() == this)
            StateManager::get()->popMenu();
        return false;
    }
    return KartSelectionScreen::onEscapePressed();
}   // onEscapePressed

// ---------------------------------------------------------------------------
void MultiplayerKartSelection::confirmSelection()
{
    // The bridge hook is reachable from JavaScript at any time. If init hasn't
    // run yet (e.g. called from JS before the screen is pushed), run it now so
    // the kart widgets exist.
    if (m_kart_widgets.empty())
    {
        init();
        if (m_kart_widgets.empty())
        {
            return;
        }
    }

    // The bridge hook is reachable from JavaScript at any time. Only confirm
    // when this picker is actually the running screen and has a player kart.
    // Guard against missing instance pointer or wrong screen type.
    KartSelectionScreen* running = getRunningInstance();
    if (running == NULL || this != running)
        return;

    // Defensive: bridge/test callers (and screen transitions) can reach this
    // before a PlayerKartWidget exists. Indexing m_kart_widgets then would
    // read past the vector and crash the wasm module.
    if (m_kart_widgets.empty())
        return;

    DynamicRibbonWidget* w = getWidget<DynamicRibbonWidget>("karts");
    if (w == NULL)
    {
        return;
    }
    const std::string selection = w->getSelectionIDString(0);
    if (selection.empty() || selection == RibbonWidget::NO_ITEM_ID)
        return;

    playerConfirm(0);
}   // confirmSelection

// ---------------------------------------------------------------------------
void MultiplayerKartSelection::afterKartsChosen()
{
    // The stock allPlayersDone() wrote the confirmed ident here for player 0.
    std::string kart = UserConfigParams::m_default_kart;
    if (kart.empty())
        kart = "kiki"; // safe fallback
    MultiplayerBridge::setLocalKart(kart);

    m_from_overworld = false;
    m_go_to_overworld_next = false;

    MultiplayerLobby* lobby = MultiplayerLobby::getShared();
    if (lobby != NULL && lobby->hasPending())
    {
        lobby->proceedAfterKartChoice(kart);
        return;
    }

    if (MultiplayerRoom::getShared() != NULL)
        MultiplayerRoom::getShared()->push();
}   // afterKartsChosen

// ---------------------------------------------------------------------------
#ifdef __EMSCRIPTEN__
/** Test/bridge hook: confirm the selected kart exactly like the GUI button. */
extern "C" void EMSCRIPTEN_KEEPALIVE solrallyMpKartConfirm()
{
    MultiplayerKartSelection* screen = MultiplayerKartSelection::getShared();
    if (screen != NULL) screen->confirmSelection();
}   // solrallyMpKartConfirm
#endif
