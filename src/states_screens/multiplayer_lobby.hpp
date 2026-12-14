// Single in-game screen for the whole Arc Rally online flow:
// landing -> browse / create -> kart choice -> lobby -> results.

#ifndef HEADER_MULTIPLAYER_LOBBY_HPP
#define HEADER_MULTIPLAYER_LOBBY_HPP

#include "guiengine/CGUISpriteBank.hpp"
#include "guiengine/screen.hpp"
#include "guiengine/widgets/button_widget.hpp"
#include "guiengine/widgets/check_box_widget.hpp"
#include "guiengine/widgets/dynamic_ribbon_widget.hpp"
#include "guiengine/widgets/icon_button_widget.hpp"
#include "guiengine/widgets/label_widget.hpp"
#include "guiengine/widgets/list_widget.hpp"
#include "guiengine/widgets/ribbon_widget.hpp"
#include "guiengine/widgets/spinner_widget.hpp"
#include "guiengine/widgets/text_box_widget.hpp"

#include <IGUIElement.h>
#include <SColor.h>
#include <string>
#include <vector>

class MultiplayerLobby : public GUIEngine::Screen,
                         public GUIEngine::ITextBoxWidgetListener
{
public:
    enum View
    {
        VIEW_LANDING,
        VIEW_BROWSE,
        VIEW_CREATE,
        VIEW_KART,
        VIEW_LOBBY,
        VIEW_RESULTS
    };

private:
    enum Pending
    {
        PENDING_NONE,
        PENDING_CREATE,
        PENDING_JOIN,
        PENDING_QUICK_JOIN
    };

    static MultiplayerLobby* s_instance;

    GUIEngine::Widget*             m_views[6];
    GUIEngine::LabelWidget*        m_landing_status;
    GUIEngine::TextBoxWidget*      m_name;
    GUIEngine::TextBoxWidget*      m_code;
    GUIEngine::SpinnerWidget*      m_entry;

    GUIEngine::LabelWidget*        m_browse_status;
    GUIEngine::LabelWidget*        m_browse_detail;
    GUIEngine::ListWidget*         m_rooms;
    irr::gui::STKModifiedSpriteBank* m_room_icons;
    GUIEngine::IconButtonWidget*   m_browse_empty_icon;
    GUIEngine::LabelWidget*        m_browse_empty_title;
    GUIEngine::LabelWidget*        m_browse_empty_hint;
    std::vector<std::string>       m_room_codes;
    std::vector<std::string>       m_room_details;
    std::vector<char>              m_room_joinable;

    GUIEngine::LabelWidget*        m_create_status;
    GUIEngine::LabelWidget*        m_create_step_label;
    GUIEngine::ButtonWidget*       m_create_next;
    GUIEngine::Widget*             m_create_steps[3];
    GUIEngine::TextBoxWidget*      m_room_name;
    // Irrlicht element the Enter listener is currently attached to. Widget
    // elements are recreated every time the screen is shown, and addListener
    // must run only once per element (and never before add() creates it).
    irr::gui::IGUIElement*         m_room_name_element;
    GUIEngine::CheckBoxWidget*     m_is_public;
    GUIEngine::CheckBoxWidget*     m_auto_start;
    GUIEngine::DynamicRibbonWidget* m_track_grid;
    GUIEngine::RibbonWidget*       m_difficulty;
    GUIEngine::DynamicRibbonWidget* m_gamemode;
    GUIEngine::SpinnerWidget*      m_laps;
    GUIEngine::SpinnerWidget*      m_seats;
    GUIEngine::SpinnerWidget*      m_time_target;
    GUIEngine::SpinnerWidget*      m_stake;

    GUIEngine::LabelWidget*        m_kart_status;
    GUIEngine::DynamicRibbonWidget* m_karts;

    GUIEngine::LabelWidget*        m_room_title;
    GUIEngine::LabelWidget*        m_room_status;
    GUIEngine::LabelWidget*        m_countdown;
    GUIEngine::LabelWidget*        m_room_code;
    GUIEngine::LabelWidget*        m_track_info;
    GUIEngine::LabelWidget*        m_host_info;
    GUIEngine::LabelWidget*        m_laps_info;
    GUIEngine::IconButtonWidget*   m_lobby_preview;
    GUIEngine::ListWidget*         m_roster;

    GUIEngine::ListWidget*         m_result_list;

    std::vector<std::string>       m_track_ids;
    std::vector<std::string>       m_kart_ids;
    std::string                    m_initial_track;
    bool                           m_create_defaults_applied;
    bool                           m_kart_locks_ready;
    bool                           m_focus_rooms;
    int                            m_last_room_selection;
    View                           m_view;
    View                           m_resume_view;
    Pending                        m_pending;
    std::string                    m_pending_code;
    // Wizard values read from the create form. They must be captured before
    // the kart picker is pushed: switching screens clears the Irrlicht GUI,
    // which nulls every lobby widget's element, so reading a textbox/spinner/
    // ribbon once the picker is up would dereference a null GUI element.
    struct PendingRoom
    {
        std::string room_name;
        std::string player_name;
        std::string identity;
        std::string track;
        std::string quality;
        std::string mode;
        std::string entry;
        int         laps;
        int         seats;
        int         time_target;
        int         stake_usdc;
        bool        is_public;
        bool        auto_start;
    };   // PendingRoom
    PendingRoom                    m_pending_room;
    void capturePendingRoom();
    std::string                    m_last_status;
    bool                           m_last_in_room;
    std::string                    m_last_phase;
    int                            m_create_step;

    static const int TEXT_COLOR_COUNT = 5;
    irr::video::SColor             m_old_text_colors[TEXT_COLOR_COUNT];
    bool                           m_text_colors_overridden;

    void applyWhiteText();
    void restoreTextColors();
    void setView(View view);
    void refreshUi();
    void refreshBrowser();
    void updateRoomSelection();
    void refreshPreview();
    void refreshKartLocks();
    void setStatus(const std::string& text);
    std::string enteredRoomName() const;
    void ensureRoomNameListener();
    std::string playerName() const;
    std::string identity() const;
    void chooseKartThen(Pending action, const std::string& code = std::string());
    void runPending();
    std::string selectedTrackId();
    std::string selectedQuality();
    std::string selectedMode();
    bool modeIsLapTrial();

    static const char* qualityId(int index)
    {
        return index == 1 ? "mid" : (index == 2 ? "high" : "low");
    }
    static int seatsValue(int index)
    {
        static const int values[] = {2, 4, 6, 8};
        return values[index >= 0 && index < 4 ? index : 1];
    }

public:
    MultiplayerLobby();

    /** The single shared instance used by the menu and all bridge hooks. */
    static MultiplayerLobby* getShared()
    {
        if (s_instance == NULL) new MultiplayerLobby();
        return s_instance;
    }

    virtual void loadedFromFile() OVERRIDE;
    virtual void beforeAddingWidget() OVERRIDE;
    virtual void init() OVERRIDE;
    virtual void tearDown() OVERRIDE;
    virtual void onUpdate(float dt) OVERRIDE;
    virtual void eventCallback(GUIEngine::Widget* widget,
                               const std::string& name,
                               const int playerID) OVERRIDE;
    /** Text-box listener: Enter advances the click-and-go room-name step. */
    virtual void onTextUpdated() OVERRIDE;
    virtual bool onEnterPressed(const irr::core::stringw& text) OVERRIDE;
    virtual std::string makeStatusMessage() const { return "Online Multiplayer"; }

    /** Local verification helper: jump directly to the Active Rooms view. */
    void debugShowBrowse() { setView(VIEW_BROWSE); }

    /** True while a create/join is waiting on the kart choice step. */
    bool hasPending() const { return m_pending != PENDING_NONE; }

    /** Continue a create/join once the kart was chosen (auto/default kart). */
    void proceedAfterKartChoice(const std::string& kart);
    void onKartPickerCancelled();

    /** Drive the create-room wizard step (0 name, 1 tracks, 2 mode/difficulty). */
    void setCreateStep(int step);

    /** Local verification helper: fill the room-name box for automated runs. */
    void setRoomName(const std::string& name);

    /** True once the lobby widgets have been loaded from file. */
    bool isLoaded() const { return m_create_step_label != NULL; }
};   // MultiplayerLobby

#endif
