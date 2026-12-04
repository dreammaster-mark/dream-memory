# Woordpuzzels — DRE@M Solutions

Lingo-achtige woordpuzzels (HTML/CSS/JS PWA). Live:
https://dreammaster-mark.github.io/dream-memory/woordpuzzels/

Versie **2026009** — duo multiplayer met TURN/STUN en duidelijkere join-fouten; woordenlijst bewerken (rood = weglaten, Opslaan houdt de rest); geen namen, afkortingen of Romeinse cijfers als oplossing/poging; kies vaste lengte 2–8 of oplopend; scores per lengte (en apart voor oplopend); overige onbekende lettercombinaties tellen nog als poging (foute letters rood); groene letters blijven op de volgende rij (klassiek Lingo); login blijft bewaard. Duo gebruikt je vaste lengte, of 5 bij oplopend (PeerJS).

```bash
# vanuit deze map
python3 -m http.server 8766 --bind 127.0.0.1
# open http://127.0.0.1:8766/
```

Installeren: banner “Toevoegen aan startscherm” of browsermenu. Offline na eerste bezoek (solo).
Duo-modus heeft internet nodig (PeerJS).
