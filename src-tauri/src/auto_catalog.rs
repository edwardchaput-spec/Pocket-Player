//! Read-only Android Auto browse tree (ADR-011).
//!
//! Nodes are `kind` or `kind:<opaque id>` strings. The Kotlin media service
//! reaches these through the token-protected loopback proxy, so the car never
//! sees credentials or authenticated Navidrome URLs.
//!
//! Android Auto shows at most four root tabs and draws every screen itself. The
//! catalogue can only suggest a layout per row ([`Style`]), a section heading,
//! and an icon.

use std::sync::Arc;

use serde::Serialize;
use tokio::sync::RwLock;

use crate::{
    error::{AppError, AppResult},
    library_index::LibraryIndex,
    local_data::LocalDatabase,
    media_proxy::valid_media_id,
    mix::{MixInput, generate_mix},
    navidrome::{AlbumSummary, ArtistSummary, NavidromeClient, PlaylistSummary, Song},
    profile::SafeProfile,
};

const LIST_LIMIT: u32 = 60;
const SHELF_LIMIT: u32 = 8;
const MAX_CHILDREN: usize = 500;
const MAX_TRACKS: usize = 500;
const SEARCH_SONGS: u32 = 50;
const GENRE_SONGS: u32 = 200;
const MIX_LENGTH: usize = 50;
/// Longer artist lists are split by initial: scrolling is limited in a car.
const ARTISTS_WITHOUT_INITIALS: usize = 60;

/// What mixes need beyond the Navidrome client.
#[derive(Clone)]
pub struct MixSource {
    pub library_index: Arc<LibraryIndex>,
    pub database: Arc<LocalDatabase>,
    pub active_profile: Arc<RwLock<Option<SafeProfile>>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Node {
    Root,
    Home,
    Library,
    AlbumList(&'static str),
    Favourites,
    Genres,
    Genre(String),
    Playlists,
    Artists,
    ArtistInitial(char),
    Artist(String),
    Album(String),
    Playlist(String),
    Search(String),
    Mix(&'static str),
    Voice(String),
}

#[derive(Debug, Clone, Copy, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Style {
    #[default]
    List,
    Grid,
    /// A row whose image is a small tinted icon rather than artwork.
    Category,
}

/// What selecting a playable row starts.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Play {
    pub node: String,
    /// Start position in the node's tracks; absent means shuffle them.
    pub index: Option<usize>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BrowseItem {
    pub id: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub cover_art: Option<String>,
    /// Name of one of the plugin's `pocket_car_*` drawables.
    pub icon: Option<&'static str>,
    /// Section heading; consecutive rows with the same one are grouped.
    pub group: Option<&'static str>,
    pub style: Style,
    /// Present on playable rows; the others open another list.
    pub play: Option<Play>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Tracks {
    pub songs: Vec<Song>,
    /// The request was for a collection rather than an order.
    pub shuffle: bool,
}

pub fn parse_node(raw: &str) -> AppResult<Node> {
    let invalid = || AppError::invalid_input("The browse node is invalid.");
    if raw.len() > 600 || raw.chars().any(char::is_control) {
        return Err(invalid());
    }
    let (kind, value) = match raw.split_once(':') {
        Some((kind, value)) => (kind, Some(value)),
        None => (raw, None),
    };
    let id = |value: Option<&str>| match value {
        Some(id) if valid_media_id(id) => Ok(id.to_owned()),
        _ => Err(invalid()),
    };
    let text = |value: &str| {
        let value = value.trim();
        (!value.is_empty() && value.len() <= 200)
            .then(|| value.to_owned())
            .ok_or_else(invalid)
    };
    match (kind, value) {
        ("root", None) => Ok(Node::Root),
        ("home", None) => Ok(Node::Home),
        ("library", None) => Ok(Node::Library),
        ("favourites", None) => Ok(Node::Favourites),
        ("genres", None) => Ok(Node::Genres),
        ("playlists", None) => Ok(Node::Playlists),
        ("artists", None) => Ok(Node::Artists),
        (list, None) => ALBUM_LISTS
            .iter()
            .find(|name| **name == list)
            .map(|name| Node::AlbumList(name))
            .ok_or_else(invalid),
        ("initial", Some(value)) => {
            let mut letters = value.chars();
            match (letters.next(), letters.next()) {
                (Some(letter), None) if letter == initial(value) => Ok(Node::ArtistInitial(letter)),
                _ => Err(invalid()),
            }
        }
        ("mix", Some(recipe)) => MIXES
            .iter()
            .find(|mix| mix.0 == recipe)
            .map(|mix| Node::Mix(mix.0))
            .ok_or_else(invalid),
        ("artist", value) => id(value).map(Node::Artist),
        ("album", value) => id(value).map(Node::Album),
        ("playlist", value) => id(value).map(Node::Playlist),
        ("genre", Some(genre)) => text(genre).map(Node::Genre),
        ("search", Some(query)) => text(query).map(Node::Search),
        ("voice", Some(query)) => text(query).map(Node::Voice),
        _ => Err(invalid()),
    }
}

pub async fn children(client: &NavidromeClient, node: &Node) -> AppResult<Vec<BrowseItem>> {
    let mut items = match node {
        Node::Root => root_items(),
        Node::Home => home_items(client).await?,
        Node::Library => library_items(),
        Node::AlbumList(list) => client
            .get_album_list(list, LIST_LIMIT, 0)
            .await?
            .into_iter()
            .map(|album| album_item(album, None))
            .collect(),
        Node::Genres => {
            let mut genres = client.get_genres().await?;
            genres.retain(|genre| genre.song_count != Some(0));
            genres.sort_by_key(|genre| genre.value.to_lowercase());
            genres
                .into_iter()
                .map(|genre| BrowseItem {
                    id: format!("genre:{}", genre.value),
                    title: genre.value,
                    subtitle: genre.song_count.map(track_count),
                    ..BrowseItem::default()
                })
                .collect()
        }
        Node::Playlists => client
            .get_playlists()
            .await?
            .into_iter()
            .map(|playlist| playlist_item(playlist, None))
            .collect(),
        Node::Artists => artist_items(client.get_artists().await?),
        Node::ArtistInitial(letter) => client
            .get_artists()
            .await?
            .into_iter()
            .filter(|artist| initial(&artist.name) == *letter)
            .map(|artist| artist_item(artist, None))
            .collect(),
        Node::Artist(id) => {
            let mut albums = client.get_artist(id).await?.albums;
            albums.sort_by_key(|album| std::cmp::Reverse(album.year));
            let mut items = Vec::with_capacity(albums.len() + 1);
            if !albums.is_empty() {
                items.push(shuffle_item(format!("artist:{id}"), "Shuffle artist"));
            }
            items.extend(albums.into_iter().map(|album| BrowseItem {
                subtitle: album.year.map(|year| year.to_string()),
                ..album_item(album, None)
            }));
            items
        }
        Node::Search(query) => search_items(client, query).await?,
        Node::Album(_) | Node::Playlist(_) | Node::Favourites | Node::Genre(_) => {
            let songs = tracks(client, None, node).await?.songs;
            song_rows(songs, &node_id(node))
        }
        Node::Mix(_) | Node::Voice(_) => {
            return Err(AppError::invalid_input("This browse node has no list."));
        }
    };
    items.truncate(MAX_CHILDREN);
    Ok(items)
}

pub async fn tracks(
    client: &NavidromeClient,
    mixes: Option<&MixSource>,
    node: &Node,
) -> AppResult<Tracks> {
    let mut tracks = match node {
        Node::Album(id) => ordered(client.get_album(id).await?.songs),
        Node::Playlist(id) => ordered(client.get_playlist(id).await?.songs),
        Node::Artist(id) => ordered(client.get_artist_songs(id).await?),
        Node::Favourites => ordered(client.get_starred().await?.songs),
        Node::Genre(genre) => ordered(client.get_songs_by_genre(genre, GENRE_SONGS, 0).await?),
        Node::Search(query) => ordered(
            client
                .search(query, 0, 0, 0, SEARCH_SONGS, 0, 0)
                .await?
                .songs,
        ),
        Node::Mix(recipe) => ordered(mix(client, mixes, recipe).await?),
        Node::Voice(query) => voice(client, mixes, query).await?,
        _ => return Err(AppError::invalid_input("This browse node has no tracks.")),
    };
    tracks.songs.truncate(MAX_TRACKS);
    Ok(tracks)
}

fn ordered(songs: Vec<Song>) -> Tracks {
    Tracks {
        songs,
        shuffle: false,
    }
}

fn shuffled(songs: Vec<Song>) -> Tracks {
    Tracks {
        songs,
        shuffle: true,
    }
}

async fn mix(
    client: &NavidromeClient,
    mixes: Option<&MixSource>,
    recipe: &str,
) -> AppResult<Vec<Song>> {
    let source = mixes.ok_or_else(AppError::no_session)?;
    let profile_id = source
        .active_profile
        .read()
        .await
        .as_ref()
        .map(|profile| profile.profile_id.clone())
        .ok_or_else(AppError::no_session)?;
    let (songs, history) = tokio::try_join!(
        source.library_index.all_songs(client, &profile_id),
        source.database.track_history(&profile_id),
    )?;
    let result = generate_mix(songs, &history, MixInput::for_recipe(recipe, MIX_LENGTH))?;
    Ok(result.items.into_iter().map(|item| item.track).collect())
}

/// Resolves a spoken request to what was most likely meant: a named playlist,
/// artist, album, or song before a general search.
async fn voice(
    client: &NavidromeClient,
    mixes: Option<&MixSource>,
    query: &str,
) -> AppResult<Tracks> {
    let request = VoiceRequest::parse(query);
    match request.kind {
        VoiceKind::Favourites => return Ok(shuffled(client.get_starred().await?.songs)),
        VoiceKind::Mix => return mix(client, mixes, "trackMix").await.map(ordered),
        _ => {}
    }
    if matches!(request.kind, VoiceKind::Any | VoiceKind::Playlist) {
        let playlist = client
            .get_playlists()
            .await?
            .into_iter()
            .find(|playlist| same_name(&playlist.name, &request.name));
        if let Some(playlist) = playlist {
            return Ok(ordered(client.get_playlist(&playlist.id).await?.songs));
        }
    }
    let found = client
        .search(&request.terms, 0, 10, 0, SEARCH_SONGS, 0, 10)
        .await?;
    let exact_artist = found
        .artists
        .iter()
        .find(|artist| same_name(&artist.name, &request.name));
    let exact_album = found
        .albums
        .iter()
        .find(|album| same_name(&album.name, &request.name));
    let artist = match request.kind {
        VoiceKind::Artist => exact_artist.or(found.artists.first()),
        VoiceKind::Any => exact_artist,
        _ => None,
    };
    if let Some(artist) = artist {
        return Ok(shuffled(client.get_artist_songs(&artist.id).await?));
    }
    let exact_song = found
        .songs
        .iter()
        .position(|song| same_name(&song.title, &request.name));
    let album = match request.kind {
        VoiceKind::Album => exact_album.or(found.albums.first()),
        VoiceKind::Any if exact_song.is_none() => exact_album,
        _ => None,
    };
    if let Some(album) = album {
        return Ok(ordered(client.get_album(&album.id).await?.songs));
    }
    let mut songs = found.songs;
    if let Some(index) = exact_song {
        let song = songs.remove(index);
        songs.insert(0, song);
    }
    if songs.is_empty() {
        if let Some(album) = found.albums.first() {
            return Ok(ordered(client.get_album(&album.id).await?.songs));
        }
        if let Some(artist) = found.artists.first() {
            return Ok(shuffled(client.get_artist_songs(&artist.id).await?));
        }
    }
    Ok(ordered(songs))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum VoiceKind {
    Any,
    Playlist,
    Artist,
    Album,
    Song,
    Favourites,
    Mix,
}

#[derive(Debug, PartialEq, Eq)]
struct VoiceRequest {
    kind: VoiceKind,
    /// The thing that was named, compared with exact matches.
    name: String,
    /// Words for the server's search.
    terms: String,
}

impl VoiceRequest {
    fn parse(query: &str) -> Self {
        let query = query.trim();
        let lower = query.to_lowercase();
        let request = |kind, name: &str| Self {
            kind,
            name: name.trim().to_owned(),
            terms: name.trim().to_owned(),
        };
        let bare = lower.strip_prefix("my ").unwrap_or(&lower);
        if [
            "favourites",
            "favorites",
            "favourite songs",
            "favorite songs",
            "liked songs",
        ]
        .contains(&bare)
        {
            return request(VoiceKind::Favourites, query);
        }
        if ["track mix", "a mix", "mix", "a track mix"].contains(&bare) {
            return request(VoiceKind::Mix, query);
        }
        for (prefix, kind) in [
            ("my playlist ", VoiceKind::Playlist),
            ("the playlist ", VoiceKind::Playlist),
            ("playlist ", VoiceKind::Playlist),
            ("the album ", VoiceKind::Album),
            ("album ", VoiceKind::Album),
            ("the artist ", VoiceKind::Artist),
            ("artist ", VoiceKind::Artist),
            ("songs by ", VoiceKind::Artist),
            ("music by ", VoiceKind::Artist),
        ] {
            // ASCII prefixes keep byte offsets valid in the original text.
            if query
                .get(..prefix.len())
                .is_some_and(|start| start.eq_ignore_ascii_case(prefix))
                && !query[prefix.len()..].trim().is_empty()
            {
                return request(kind, &query[prefix.len()..]);
            }
        }
        if let Some((title, artist)) = query.split_once(" by ")
            && !title.trim().is_empty()
            && !artist.trim().is_empty()
        {
            return Self {
                kind: VoiceKind::Song,
                name: title.trim().to_owned(),
                terms: format!("{} {}", title.trim(), artist.trim()),
            };
        }
        request(VoiceKind::Any, query)
    }
}

/// Speech has no punctuation or case, and often drops a leading "the".
fn same_name(left: &str, right: &str) -> bool {
    fn plain(name: &str) -> String {
        let words = name
            .to_lowercase()
            .replace('&', " and ")
            .chars()
            .filter(|character| character.is_alphanumeric() || character.is_whitespace())
            .collect::<String>();
        let mut words: Vec<_> = words.split_whitespace().collect();
        if words.len() > 1 && words[0] == "the" {
            words.remove(0);
        }
        words.join(" ")
    }
    let left = plain(left);
    !left.is_empty() && left == plain(right)
}

fn root_items() -> Vec<BrowseItem> {
    [
        ("home", "Home", "home"),
        ("playlists", "Playlists", "playlists"),
        ("artists", "Artists", "artists"),
        ("library", "Library", "library"),
    ]
    .into_iter()
    .map(|(id, title, icon)| BrowseItem {
        id: id.to_owned(),
        title: title.to_owned(),
        icon: Some(icon),
        ..BrowseItem::default()
    })
    .collect()
}

fn library_items() -> Vec<BrowseItem> {
    [
        ("favourites", "Favourite songs", "star"),
        ("starred", "Favourite albums", "star"),
        ("newest", "Recently added", "new"),
        ("recent", "Recently played", "recent"),
        ("frequent", "Most played", "frequent"),
        ("genres", "Genres", "genres"),
        ("random", "Random albums", "shuffle"),
    ]
    .into_iter()
    .map(|(id, title, icon)| BrowseItem {
        id: id.to_owned(),
        title: title.to_owned(),
        icon: Some(icon),
        style: Style::Category,
        ..BrowseItem::default()
    })
    .collect()
}

async fn home_items(client: &NavidromeClient) -> AppResult<Vec<BrowseItem>> {
    let (recent, newest, frequent) = tokio::join!(
        client.get_album_list("recent", SHELF_LIMIT, 0),
        client.get_album_list("newest", SHELF_LIMIT, 0),
        client.get_album_list("frequent", SHELF_LIMIT, 0),
    );
    if recent.is_err() && newest.is_err() && frequent.is_err() {
        return newest.map(|_| Vec::new());
    }
    let mut items = mix_items();
    for (group, albums) in [
        ("Recently played", recent),
        ("Recently added", newest),
        ("Most played", frequent),
    ] {
        // One failed shelf should not empty the whole screen.
        items.extend(
            albums
                .unwrap_or_default()
                .into_iter()
                .map(|album| album_item(album, Some(group))),
        );
    }
    Ok(items)
}

fn mix_items() -> Vec<BrowseItem> {
    MIXES
        .iter()
        .map(|(recipe, title, subtitle)| BrowseItem {
            id: format!("mix:{recipe}"),
            title: (*title).to_owned(),
            subtitle: Some((*subtitle).to_owned()),
            icon: Some("mix"),
            group: Some("Made for you"),
            style: Style::Category,
            play: Some(Play {
                node: format!("mix:{recipe}"),
                index: Some(0),
            }),
            ..BrowseItem::default()
        })
        .collect()
}

async fn search_items(client: &NavidromeClient, query: &str) -> AppResult<Vec<BrowseItem>> {
    let (found, playlists) = tokio::join!(
        client.search(query, 0, 5, 0, SEARCH_SONGS, 0, 8),
        client.get_playlists(),
    );
    let found = found?;
    let wanted = query.to_lowercase();
    let mut items: Vec<BrowseItem> = found
        .artists
        .into_iter()
        .map(|artist| artist_item(artist, Some("Artists")))
        .collect();
    items.extend(
        found
            .albums
            .into_iter()
            .map(|album| album_item(album, Some("Albums"))),
    );
    items.extend(
        playlists
            .unwrap_or_default()
            .into_iter()
            .filter(|playlist| playlist.name.to_lowercase().contains(&wanted))
            .take(5)
            .map(|playlist| playlist_item(playlist, Some("Playlists"))),
    );
    let node = format!("search:{query}");
    items.extend(
        found
            .songs
            .into_iter()
            .enumerate()
            .map(|(index, song)| BrowseItem {
                group: Some("Songs"),
                ..song_item(song, &node, index)
            }),
    );
    Ok(items)
}

fn artist_items(artists: Vec<ArtistSummary>) -> Vec<BrowseItem> {
    if artists.len() <= ARTISTS_WITHOUT_INITIALS {
        return artists
            .into_iter()
            .map(|artist| artist_item(artist, None))
            .collect();
    }
    let mut initials = std::collections::BTreeMap::<char, usize>::new();
    for artist in &artists {
        *initials.entry(initial(&artist.name)).or_default() += 1;
    }
    initials
        .into_iter()
        .map(|(letter, count)| BrowseItem {
            id: format!("initial:{letter}"),
            title: letter.to_string(),
            subtitle: Some(match count {
                1 => "1 artist".to_owned(),
                count => format!("{count} artists"),
            }),
            ..BrowseItem::default()
        })
        .collect()
}

/// The letter an artist is filed under; `#` for digits and symbols.
fn initial(name: &str) -> char {
    let name = name.trim();
    let name = match name.get(..4) {
        Some(article) if article.eq_ignore_ascii_case("the ") => name[4..].trim_start(),
        _ => name,
    };
    name.chars()
        .next()
        .filter(|letter| letter.is_alphabetic())
        .and_then(|letter| letter.to_uppercase().next())
        .unwrap_or('#')
}

fn song_rows(songs: Vec<Song>, node: &str) -> Vec<BrowseItem> {
    let mut items = Vec::with_capacity(songs.len() + 1);
    if songs.len() > 1 {
        items.push(shuffle_item(node.to_owned(), "Shuffle"));
    }
    items.extend(
        songs
            .into_iter()
            .enumerate()
            .map(|(index, song)| song_item(song, node, index)),
    );
    items
}

fn shuffle_item(node: String, title: &str) -> BrowseItem {
    BrowseItem {
        id: format!("shuffle:{node}"),
        title: title.to_owned(),
        icon: Some("shuffle"),
        style: Style::Category,
        play: Some(Play { node, index: None }),
        ..BrowseItem::default()
    }
}

fn album_item(album: AlbumSummary, group: Option<&'static str>) -> BrowseItem {
    BrowseItem {
        id: format!("album:{}", album.id),
        title: album.name,
        subtitle: album.artist,
        cover_art: album.cover_art,
        group,
        style: Style::Grid,
        ..BrowseItem::default()
    }
}

fn artist_item(artist: ArtistSummary, group: Option<&'static str>) -> BrowseItem {
    BrowseItem {
        id: format!("artist:{}", artist.id),
        title: artist.name,
        cover_art: artist.cover_art,
        group,
        ..BrowseItem::default()
    }
}

fn playlist_item(playlist: PlaylistSummary, group: Option<&'static str>) -> BrowseItem {
    BrowseItem {
        id: format!("playlist:{}", playlist.id),
        title: playlist.name,
        subtitle: playlist
            .song_count
            .map(|count| track_count(u64::from(count))),
        cover_art: playlist.cover_art,
        group,
        ..BrowseItem::default()
    }
}

fn song_item(song: Song, node: &str, index: usize) -> BrowseItem {
    BrowseItem {
        id: song.id,
        title: song.title,
        subtitle: song.display_artist.or(song.artist),
        cover_art: song.cover_art,
        play: Some(Play {
            node: node.to_owned(),
            index: Some(index),
        }),
        ..BrowseItem::default()
    }
}

fn track_count(count: u64) -> String {
    match count {
        1 => "1 track".to_owned(),
        count => format!("{count} tracks"),
    }
}

/// The string form of a node whose children are its own tracks.
fn node_id(node: &Node) -> String {
    match node {
        Node::Album(id) => format!("album:{id}"),
        Node::Playlist(id) => format!("playlist:{id}"),
        Node::Genre(genre) => format!("genre:{genre}"),
        _ => "favourites".to_owned(),
    }
}

const ALBUM_LISTS: &[&str] = &["newest", "recent", "frequent", "starred", "random"];

/// Recipe, title, and subtitle of the mixes that need no further choice.
const MIXES: &[(&str, &str, &str)] = &[
    (
        "trackMix",
        "Track Mix",
        "A fresh draw from your whole library",
    ),
    (
        "forgottenFavourites",
        "Forgotten Favourites",
        "Songs you love but have not played lately",
    ),
    (
        "lowPlayDiscovery",
        "Low-Play Discovery",
        "Songs you have hardly heard",
    ),
    (
        "recentlyAdded",
        "Recently Added Mix",
        "New arrivals in your library",
    ),
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_known_nodes_and_keeps_ids_opaque() {
        for (raw, node) in [
            ("root", Node::Root),
            ("home", Node::Home),
            ("newest", Node::AlbumList("newest")),
            ("album:al:01:x", Node::Album("al:01:x".to_owned())),
            ("initial:#", Node::ArtistInitial('#')),
            ("mix:trackMix", Node::Mix("trackMix")),
            ("genre:Pop/Rock", Node::Genre("Pop/Rock".to_owned())),
            (
                "search:  night ferry ",
                Node::Search("night ferry".to_owned()),
            ),
        ] {
            assert_eq!(parse_node(raw).unwrap(), node);
        }
    }

    #[test]
    fn rejects_unknown_or_unsafe_nodes() {
        for raw in [
            "",
            "albums",
            "album:",
            "album:../x",
            "album:a/b",
            "root:x",
            "search:",
            "search:   ",
            "newest\n",
            "mix:genreMix",
            "initial:ab",
            "initial:a",
        ] {
            assert!(parse_node(raw).is_err(), "{raw:?} should be rejected");
        }
    }

    #[test]
    fn every_listed_node_parses_and_the_root_fits_four_tabs() {
        assert_eq!(root_items().len(), 4);
        for item in root_items().into_iter().chain(library_items()) {
            assert!(parse_node(&item.id).is_ok(), "{}", item.id);
        }
        for item in mix_items() {
            assert!(parse_node(&item.play.unwrap().node).is_ok());
        }
    }

    fn song(id: &str) -> Song {
        serde_json::from_value(serde_json::json!({ "id": id, "title": id })).unwrap()
    }

    #[test]
    fn a_shuffle_row_does_not_shift_track_positions() {
        let rows = song_rows(vec![song("a"), song("b")], "album:x");
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].play.as_ref().unwrap().index, None);
        assert_eq!(rows[1].play.as_ref().unwrap().index, Some(0));
        assert_eq!(rows[2].play.as_ref().unwrap().index, Some(1));
        assert_eq!(song_rows(vec![song("a")], "album:x").len(), 1);
    }

    #[test]
    fn long_artist_lists_are_split_by_initial() {
        let artists = |count: usize| -> Vec<ArtistSummary> {
            (0..count)
                .map(|index| {
                    let name = ["The Beatles", "2 Unlimited", "Bjork"][index % 3];
                    serde_json::from_value(serde_json::json!({
                        "id": index.to_string(), "name": name
                    }))
                    .unwrap()
                })
                .collect()
        };
        assert_eq!(artist_items(artists(6)).len(), 6);
        let ids: Vec<_> = artist_items(artists(90))
            .into_iter()
            .map(|item| item.id)
            .collect();
        assert_eq!(ids, ["initial:#", "initial:B"]);
        assert_eq!(initial("the"), 'T');
        assert_eq!(initial("Ämne"), 'Ä');
    }

    #[test]
    fn understands_spoken_requests() {
        for (query, kind, name, terms) in [
            (
                "My favourites",
                VoiceKind::Favourites,
                "My favourites",
                "My favourites",
            ),
            ("track mix", VoiceKind::Mix, "track mix", "track mix"),
            (
                "Playlist Road Trip",
                VoiceKind::Playlist,
                "Road Trip",
                "Road Trip",
            ),
            (
                "songs by Nina Simone",
                VoiceKind::Artist,
                "Nina Simone",
                "Nina Simone",
            ),
            (
                "Dusk by Ines Vale",
                VoiceKind::Song,
                "Dusk",
                "Dusk Ines Vale",
            ),
            ("Stand by me", VoiceKind::Song, "Stand", "Stand me"),
            ("Dusk", VoiceKind::Any, "Dusk", "Dusk"),
        ] {
            let request = VoiceRequest::parse(query);
            assert_eq!(
                (request.kind, request.name.as_str(), request.terms.as_str()),
                (kind, name, terms),
                "{query}"
            );
        }
        assert!(same_name("The B-52's", "b52s"));
        assert!(same_name("Marlow & The Tides", "marlow and the tides"));
        assert!(!same_name("...", "!!!"));
    }
}
