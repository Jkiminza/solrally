// Kart selection for Arc Rally online rooms. Reuses the stock kart picker but
// sends the player to the room lobby (not the normal race-setup screen) once
// the kart is confirmed.

#ifndef HEADER_MULTIPLAYER_KART_SELECTION_HPP
#define HEADER_MULTIPLAYER_KART_SELECTION_HPP

#include "states_screens/offline_kart_selection.hpp"

class MultiplayerKartSelection : public OfflineKartSelectionScreen
{
private:
    static MultiplayerKartSelection* s_instance;

protected:
    virtual void afterKartsChosen() OVERRIDE;

public:
    MultiplayerKartSelection();

    static MultiplayerKartSelection* getShared()
    {
        if (s_instance == NULL) new MultiplayerKartSelection();
        return s_instance;
    }

    virtual void init() OVERRIDE;

    /** Same path as the GUI's confirm button (used by the JS bridge). */
    void confirmSelection();

    virtual bool onEscapePressed() OVERRIDE;
};   // MultiplayerKartSelection

#endif
