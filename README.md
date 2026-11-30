<p align="center">
  <img src="docs/icon.png" width="96" alt="">
</p>

<h1 align="center">Discord Voice Overlay</h1>

<p align="center">
  Overlay Twitch / OBS qui affiche le salon vocal Discord où tu es, qui est présent et qui parle.
  <br><br>
  <a href="https://github.com/IlyesLRS/discord-voice-overlay/releases/latest"><b>⬇️ Télécharger pour Windows</b></a>
</p>

<p align="center">
  <img src="docs/overlay.png" width="480" alt="Aperçu de l'overlay">
</p>

## Fonctionnalités

- **Détection automatique du salon vocal** : l'overlay suit tes changements de salon tout seul.
- **Qui parle** : anneau lumineux autour de l'avatar ; ceux qui ne parlent pas sont grisés.
- **Muet / sourd** : icône à côté du pseudo.
- **Aucune fenêtre** : le programme tourne en arrière-plan, avec une icône près de l'horloge.
- **Démarrage avec Windows** en option.
- **Page de configuration** avec personnalisation et aperçu en direct.
- **CSS personnalisé** : éditeur intégré, aperçu pendant la frappe, appliqué dans OBS sans actualiser.
- **Sans installation de dépendances** : un seul `.exe`.

## Installation

1. Télécharge **`DiscordVoiceOverlay.exe`** depuis la [dernière version](https://github.com/IlyesLRS/discord-voice-overlay/releases/latest) et lance-le.
   > Windows peut afficher « Windows a protégé votre ordinateur » : clique **Informations complémentaires → Exécuter quand même** (le programme n'est pas signé).
2. La page de configuration s'ouvre dans ton navigateur. Choisis le dossier d'installation et si tu veux un raccourci sur le bureau et dans le menu Démarrer.
3. Suis les 3 étapes affichées :
   1. Crée une application sur le [portail développeur Discord](https://discord.com/developers/applications) et ajoute `http://localhost:3000/callback` dans **OAuth2 → Redirects**.
   2. Colle le **Client ID** et le **Client Secret**, puis accepte la fenêtre d'autorisation dans Discord.
   3. Ajoute l'URL donnée dans OBS : **Sources → + → Navigateur** (largeur 400, hauteur 600).

C'est tout. L'application Discord doit être ouverte sur le même PC (la version navigateur ne fonctionne pas).

<p align="center">
  <img src="docs/setup.png" width="640" alt="Page de configuration">
</p>

## Utilisation

- **Icône près de l'horloge** (clic droit) : ouvrir la configuration, copier l'URL pour OBS, lancer au démarrage de Windows, quitter.
- La pastille de l'icône indique l'état : 🟢 connecté · 🟡 en attente de Discord · 🔴 à configurer.
- Relancer le programme quand il tourne déjà rouvre la page de configuration (aussi sur http://localhost:3000/setup).

### Options de l'URL

La page de configuration génère l'URL pour toi, mais tu peux aussi l'écrire à la main :

| Option | Effet |
|---|---|
| `demo=1` | Faux salon animé, pour placer l'overlay sans être en vocal |
| `layout=horizontal` | Avatars en ligne au lieu d'une colonne |
| `compact=1` | Avatars seuls, sans pseudo |
| `hideSelf=1` | Cache ton propre avatar |
| `hideHeader=1` | Cache le nom du salon |
| `onlySpeaking=1` | N'affiche que ceux qui parlent |
| `dim=0` | Ne grise pas ceux qui ne parlent pas |
| `size=56` | Taille des avatars en pixels (44 par défaut) |
| `color=9146ff` | Couleur de l'anneau quand quelqu'un parle |

Exemple : `http://localhost:3000/overlay.html?layout=horizontal&hideSelf=1&color=9146ff`

### CSS personnalisé

Dans la page de configuration, la section **🎨 CSS personnalisé** permet de changer entièrement le style :
l'aperçu se met à jour pendant que tu tapes, et **Enregistrer** (ou `Ctrl+S`) l'applique dans OBS sans actualiser la source.
Des exemples prêts à l'emploi sont proposés (néon, sans fond, avatars carrés, grille, police Google Fonts…).

Toute règle écrite remplace le style par défaut, même un simple sélecteur. Exemple :

```css
:root { --speak: #9146ff; }                 /* couleur quand quelqu'un parle */
.name { color: #ffd84d; font-size: 18px; }  /* pseudos */
.user { background: none; }                 /* bulles sans fond */
.user.self { display: none; }               /* se cacher soi-même */
```

| Élément | Description |
|---|---|
| `#header`, `.channel-name`, `.guild` | Bulle du nom du salon |
| `#list` | Conteneur de la liste |
| `.user` | Bulle d'une personne (`.speaking`, `.quiet`, `.muted`, `.deafened`, `.self`) |
| `.user[data-user-id="…"]` | Une personne précise (ID Discord) |
| `.avatar-box`, `.avatar`, `.name`, `.icons` | Avatar, pseudo, icônes muet / sourd |
| `--size`, `--speak`, `--bg`, `--name`, `--text`, `--muted` | Variables de taille et de couleurs |

Le CSS est enregistré dans `custom.css`, dans le dossier d'installation.

## Questions fréquentes

**Pourquoi faut-il créer sa propre application Discord ?**
Discord réserve l'accès au vocal en local (RPC) aux applications qu'il a approuvées, et n'en approuve plus de nouvelles. Sans approbation, seul le créateur de l'application peut l'utiliser. Avec une application par personne, ça marche pour tout le monde, sans partager de secret.

**Mes identifiants sont-ils en sécurité ?**
Ils restent sur ton PC (`config.json` et `token.json`, dans le dossier d'installation). Le programme n'écoute que sur ton ordinateur et refuse les requêtes venant d'autres sites. Ne partage jamais ces fichiers et ne les montre pas en stream.

**Ça ne marche pas ?**
La page de configuration affiche l'état et les erreurs courantes. Le journal détaillé se trouve dans `overlay.log`, dans le dossier d'installation.

## Développement

```bash
node server.js          # lancer depuis les sources (Node.js 22+, aucune dépendance)
build-exe.bat           # fabriquer l'exe en local (Windows)
```

Chaque Release publiée sur GitHub déclenche la compilation et les tests du `.exe` (GitHub Actions), puis l'ajoute à la Release.

## Licence

[MIT](LICENSE)
