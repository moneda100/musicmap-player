//! Genre genealogy (Musicmap-inspired, bundled offline) and local discovery logic.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::model::Track;
use crate::trackkey::normalize_text;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Genre {
    pub id: String,
    pub name: String,
    pub family: String,
    pub era_start: i32,
    #[serde(default)]
    pub era_end: Option<i32>,
    #[serde(default)]
    pub region: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub artists: Vec<String>,
    #[serde(default)]
    pub parents: Vec<String>,
    #[serde(default)]
    pub aliases: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
struct GenreFile {
    attribution: String,
    genres: Vec<Genre>,
}

#[derive(Debug, Clone, Serialize)]
pub struct GenreMapDto {
    pub attribution: String,
    pub genres: Vec<Genre>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Neighbor {
    pub id: String,
    pub name: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenreRec {
    pub id: String,
    pub name: String,
    pub family: String,
    pub reason: String,
    pub score: f64,
    pub local_count: usize,
    pub artists: Vec<String>,
}

pub struct GenreMap {
    attribution: String,
    genres: Vec<Genre>,
    index: HashMap<String, usize>,
    children: HashMap<String, Vec<String>>,
    alias_lookup: HashMap<String, String>,
    artist_lookup: HashMap<String, Vec<String>>,
}

impl GenreMap {
    pub fn load() -> Self {
        let raw = include_str!("../data/genres.json");
        let file: GenreFile = serde_json::from_str(raw).expect("bundled genres.json must be valid");
        let mut map = Self {
            attribution: file.attribution,
            genres: file.genres,
            index: HashMap::new(),
            children: HashMap::new(),
            alias_lookup: HashMap::new(),
            artist_lookup: HashMap::new(),
        };
        for (i, g) in map.genres.iter().enumerate() {
            map.index.insert(g.id.clone(), i);
            for alias in std::iter::once(&g.name).chain(g.aliases.iter()).chain(std::iter::once(&g.id)) {
                map.alias_lookup.insert(normalize_text(alias), g.id.clone());
            }
            for a in &g.artists {
                let list = map.artist_lookup.entry(normalize_text(a)).or_default();
                if !list.contains(&g.id) {
                    list.push(g.id.clone());
                }
            }
        }
        for g in &map.genres {
            for p in &g.parents {
                map.children.entry(p.clone()).or_default().push(g.id.clone());
            }
        }
        map
    }

    pub fn dto(&self) -> GenreMapDto {
        GenreMapDto { attribution: self.attribution.clone(), genres: self.genres.clone() }
    }

    pub fn get(&self, id: &str) -> Option<&Genre> {
        self.index.get(id).map(|&i| &self.genres[i])
    }

    pub fn len(&self) -> usize {
        self.genres.len()
    }

    pub fn is_empty(&self) -> bool {
        self.genres.is_empty()
    }

    pub fn children_of(&self, id: &str) -> Vec<String> {
        self.children.get(id).cloned().unwrap_or_default()
    }

    pub fn neighbors(&self, id: &str) -> Vec<Neighbor> {
        let mut out = Vec::new();
        if let Some(g) = self.get(id) {
            for p in &g.parents {
                if let Some(pg) = self.get(p) {
                    out.push(Neighbor { id: pg.id.clone(), name: pg.name.clone(), kind: "parent".into() });
                }
            }
        }
        for c in self.children_of(id) {
            if let Some(cg) = self.get(&c) {
                out.push(Neighbor { id: cg.id.clone(), name: cg.name.clone(), kind: "child".into() });
            }
        }
        out
    }

    /// Genre ids matched by a free-form genre tag (e.g. "Rock / Indie").
    pub fn genres_from_tag(&self, tag: &str) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        if normalize_text(tag).is_empty() {
            return out;
        }
        // Split combined tags like "rock / indie" or "soul, funk".
        for part in tag.split(['/', ',', ';', '|']) {
            let key = normalize_text(part);
            if key.is_empty() {
                continue;
            }
            if let Some(id) = self.alias_lookup.get(&key) {
                if !out.contains(id) {
                    out.push(id.clone());
                }
            } else {
                // Substring match for tags like "Indie Rock 2010s" (longest alias wins).
                let mut best: Option<(usize, &String)> = None;
                for (alias, id) in &self.alias_lookup {
                    if alias.len() >= 4 && key.contains(alias.as_str()) {
                        if best.map(|(l, _)| alias.len() > l).unwrap_or(true) {
                            best = Some((alias.len(), id));
                        }
                    }
                }
                if let Some((_, id)) = best {
                    if !out.contains(id) {
                        out.push(id.clone());
                    }
                }
            }
        }
        out
    }

    /// Genre ids associated with a known artist name.
    pub fn genres_for_artist(&self, artist: &str) -> Vec<String> {
        self.artist_lookup.get(&normalize_text(artist)).cloned().unwrap_or_default()
    }

    /// Genre ids inferred from the track's own genre tag or its artist.
    pub fn genres_for_track(&self, track: &Track) -> Vec<String> {
        let mut out = self.genres_from_tag(&track.genre);
        for id in self.genres_for_artist(&track.artist) {
            if !out.contains(&id) {
                out.push(id);
            }
        }
        out
    }

    /// Genre ids inferred from a song title and channel/artist name. Known
    /// artists are the strongest signal, then genre words as whole tokens.
    /// Words consumed by an artist name ("Daft Punk" -> house, not punk) are ignored.
    pub fn identify_song(&self, title: &str, artist: &str) -> Vec<String> {
        fn find_all(hay: &str, needle: &str) -> Vec<(usize, usize)> {
            let padded = format!(" {} ", needle);
            let mut res = Vec::new();
            let mut from = 0;
            while let Some(pos) = hay[from..].find(&padded) {
                let start = from + pos + 1;
                res.push((start, start + needle.len()));
                from = start;
            }
            res
        }
        let norm_title = normalize_text(title);
        let norm_artist = normalize_text(artist);
        let padded_title = format!(" {} ", norm_title);
        let padded_artist = format!(" {} ", norm_artist);
        let compact_title = norm_title.replace(' ', "");
        let compact_artist = norm_artist.replace(' ', "");
        let mut out: Vec<String> = Vec::new();
        let push = |out: &mut Vec<String>, id: &str| {
            if !out.iter().any(|x| x == id) {
                out.push(id.to_string());
            }
        };
        let mut title_spans: Vec<(usize, usize)> = Vec::new();
        let mut artist_spans: Vec<(usize, usize)> = Vec::new();
        let mut names: Vec<&str> = self.artist_lookup.keys().map(|s| s.as_str()).collect();
        names.sort_by(|a, b| b.len().cmp(&a.len()).then(a.cmp(b)));
        for name in names {
            let mut hit = false;
            if name.len() >= 4 {
                // Anywhere in the channel/artist field.
                for sp in find_all(&padded_artist, name) {
                    artist_spans.push(sp);
                    hit = true;
                }
                // In the title only at the start ("Artist - Song") or for
                // distinctive multi-word names anywhere.
                if padded_title.starts_with(&format!(" {} ", name)) {
                    title_spans.push((1, 1 + name.len()));
                    hit = true;
                } else if name.contains(' ') && name.len() >= 8 {
                    let spans = find_all(&padded_title, name);
                    if !spans.is_empty() {
                        title_spans.extend(spans);
                        hit = true;
                    }
                }
            }
            // Handles without word breaks: "DaftPunkVEVO" starts with the artist.
            let compact: String = name.chars().filter(|c| *c != ' ').collect();
            if compact.len() >= 6 && (compact_title.starts_with(&compact) || compact_artist.contains(&compact)) {
                hit = true;
            }
            if hit {
                if let Some(ids) = self.artist_lookup.get(name) {
                    for id in ids {
                        push(&mut out, id);
                    }
                }
            }
        }
        let blocked = |spans: &[(usize, usize)], a: usize, b: usize| {
            spans.iter().any(|&(s, e)| a < e && b > s)
        };
        let mut alias_hits: Vec<(usize, &str, &String)> = Vec::new();
        for (alias, id) in &self.alias_lookup {
            if alias.len() < 3 {
                continue;
            }
            let valid = |hay: &str, spans: &[(usize, usize)]| {
                find_all(hay, alias).iter().any(|&(a, b)| !blocked(spans, a, b))
            };
            if valid(&padded_title, &title_spans) || valid(&padded_artist, &artist_spans) {
                alias_hits.push((alias.len(), alias.as_str(), id));
            }
        }
        alias_hits.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(b.1)));
        for (_, _, id) in alias_hits {
            push(&mut out, id);
        }
        out
    }

    /// Genre ids inferred from a single free-text string.
    pub fn identify_text(&self, text: &str) -> Vec<String> {
        self.identify_song(text, "")
    }

    /// Parent, child and sibling genres around `id`, closest relations first.
    pub fn similar_genres(&self, id: &str) -> Vec<Neighbor> {
        let Some(g) = self.get(id) else { return Vec::new() };
        let mut out: Vec<Neighbor> = Vec::new();
        let mut seen: HashSet<String> = HashSet::from([id.to_string()]);
        let add = |out: &mut Vec<Neighbor>, seen: &mut HashSet<String>, gid: &str, kind: &str| {
            if seen.insert(gid.to_string()) {
                if let Some(x) = self.get(gid) {
                    out.push(Neighbor { id: x.id.clone(), name: x.name.clone(), kind: kind.into() });
                }
            }
        };
        for c in self.children_of(id) {
            add(&mut out, &mut seen, &c, "child");
        }
        for p in &g.parents {
            add(&mut out, &mut seen, p, "parent");
        }
        for p in &g.parents {
            for c in self.children_of(p) {
                add(&mut out, &mut seen, &c, "sibling");
            }
        }
        out
    }

    /// Tracks in the library that belong to a genre or one of its direct neighbors.
    pub fn tracks_for_genre(&self, id: &str, library: &[Track]) -> Vec<Track> {
        let mut allowed: HashSet<String> = HashSet::new();
        allowed.insert(id.to_string());
        if let Some(g) = self.get(id) {
            for p in &g.parents {
                allowed.insert(p.clone());
            }
        }
        for c in self.children_of(id) {
            for cc in self.children_of(&c) {
                allowed.insert(cc);
            }
            allowed.insert(c);
        }
        let mut direct = Vec::new();
        let mut related = Vec::new();
        for t in library {
            let gs = self.genres_for_track(t);
            if gs.iter().any(|g| g == id) {
                direct.push(t.clone());
            } else if gs.iter().any(|g| allowed.contains(g)) {
                related.push(t.clone());
            }
        }
        direct.extend(related);
        direct
    }

    pub fn similar_artists(&self, genre_id: &str) -> Vec<String> {
        let mut out = Vec::new();
        if let Some(g) = self.get(genre_id) {
            out.extend(g.artists.iter().cloned());
        }
        for c in self.children_of(genre_id) {
            if let Some(cg) = self.get(&c) {
                for a in &cg.artists {
                    if !out.contains(a) {
                        out.push(a.clone());
                    }
                }
            }
        }
        out
    }

    /// Rank genres from listening history + favorites, with neighbor spread.
    pub fn recommendations(&self, history: &[Track], favorites: &[Track], library: &[Track]) -> Vec<GenreRec> {
        let mut scores: HashMap<String, f64> = HashMap::new();
        let mut seed_names: HashMap<String, String> = HashMap::new();
        fn add(scores: &mut HashMap<String, f64>, seed_names: &mut HashMap<String, String>, id: &str, weight: f64, seed: Option<&str>) {
            *scores.entry(id.to_string()).or_insert(0.0) += weight;
            if let Some(s) = seed {
                seed_names.entry(id.to_string()).or_insert_with(|| s.to_string());
            }
        }
        for t in history {
            for g in self.genres_for_track(t) {
                add(&mut scores, &mut seed_names, &g, 3.0, Some(&t.title));
                let name = self.get(&g).map(|x| x.name.clone()).unwrap_or_default();
                let parents = self.get(&g).map(|x| x.parents.clone()).unwrap_or_default();
                for p in &parents {
                    add(&mut scores, &mut seed_names, p, 1.0, Some(&name));
                }
                for c in self.children_of(&g) {
                    add(&mut scores, &mut seed_names, &c, 1.0, Some(&name));
                }
            }
        }
        for t in favorites {
            for g in self.genres_for_track(t) {
                add(&mut scores, &mut seed_names, &g, 2.0, Some(&t.title));
                for c in self.children_of(&g) {
                    add(&mut scores, &mut seed_names, &c, 0.5, None);
                }
            }
        }
        // Without any signal, feature the most connected roots as a starting point.
        if scores.is_empty() {
            for g in &self.genres {
                if g.parents.is_empty() {
                    add(&mut scores, &mut seed_names, &g.id, 1.0, None);
                }
            }
        }
        let mut ranked: Vec<GenreRec> = scores
            .into_iter()
            .filter_map(|(id, score)| {
                let g = self.get(&id)?;
                let local_count = library.iter().filter(|t| self.genres_for_track(t).iter().any(|x| x == &id)).count();
                Some(GenreRec {
                    id: g.id.clone(),
                    name: g.name.clone(),
                    family: g.family.clone(),
                    reason: match seed_names.get(&id) {
                        Some(seed) => format!("Porque escuchas {}", seed),
                        None => format!("Cerca de tu música en {}", g.family),
                    },
                    score,
                    local_count,
                    artists: g.artists.iter().take(3).cloned().collect(),
                })
            })
            .collect();
        // Prefer genres the user can actually play locally when scores tie.
        ranked.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then(b.local_count.cmp(&a.local_count))
                .then(a.name.cmp(&b.name))
        });
        ranked.truncate(8);
        ranked
    }

    /// Library tracks in this genre that have not been played yet.
    pub fn hidden_gems(&self, genre_id: &str, history: &[Track], library: &[Track]) -> Vec<Track> {
        let played: HashSet<&str> = history.iter().map(|t| t.key.as_str()).collect();
        self.tracks_for_genre(genre_id, library)
            .into_iter()
            .filter(|t| !played.contains(t.key.as_str()))
            .take(30)
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn track(title: &str, artist: &str, genre: &str) -> Track {
        Track::local(format!("/m/{}.mp3", title), title.into(), artist.into(), String::new(), genre.into(), 100.0)
    }

    #[test]
    fn bundled_data_is_valid_and_dags_are_acyclic() {
        let m = GenreMap::load();
        assert!(m.len() >= 80, "expected a rich map, got {}", m.len());
        for g in &m.genres {
            for p in &g.parents {
                assert!(m.get(p).is_some(), "genre {} references unknown parent {}", g.id, p);
            }
            assert!(!g.description.is_empty(), "{} lacks description", g.id);
            assert!(!g.artists.is_empty(), "{} lacks artists", g.id);
        }
        // Parent links must form a DAG (no cycles) so the map layout can be ordered by era.
        let mut visiting = HashSet::new();
        let mut done = HashSet::new();
        fn visit(m: &GenreMap, id: &str, visiting: &mut HashSet<String>, done: &mut HashSet<String>) -> bool {
            if done.contains(id) {
                return true;
            }
            if !visiting.insert(id.to_string()) {
                return false;
            }
            if let Some(g) = m.get(id) {
                for p in &g.parents {
                    if !visit(m, p, visiting, done) {
                        return false;
                    }
                }
            }
            visiting.remove(id);
            done.insert(id.to_string());
            true
        }
        for g in &m.genres {
            assert!(visit(&m, &g.id, &mut visiting, &mut done), "cycle involving {}", g.id);
        }
    }

    #[test]
    fn matches_tracks_by_tag_and_artist() {
        let m = GenreMap::load();
        let by_tag = track("x", "Unknown", "Indie Rock");
        assert_eq!(m.genres_for_track(&by_tag), vec!["indie-rock"]);
        let by_accent = track("y", "Unknown", "Reguetón");
        assert_eq!(m.genres_for_track(&by_accent), vec!["reggaeton"]);
        let by_artist = track("z", "Bad Bunny", "");
        assert!(m.genres_for_track(&by_artist).contains(&"reggaeton".to_string()));
        let combined = track("w", "Unknown", "Soul / Funk");
        let gs = m.genres_for_track(&combined);
        assert!(gs.contains(&"soul".to_string()) && gs.contains(&"funk".to_string()));
        assert!(m.genres_for_track(&track("v", "Nobody", "")).is_empty());
    }

    #[test]
    fn recommendations_react_to_history_and_neighbors() {
        let m = GenreMap::load();
        let lib = vec![
            track("A", "Unknown", "rock"),
            track("B", "Unknown", "blues"),
            track("C", "Unknown", "reggaeton"),
        ];
        let history = vec![track("A", "Unknown", "rock")];
        let recs = m.recommendations(&history, &[], &lib);
        assert!(!recs.is_empty());
        assert_eq!(recs[0].id, "rock");
        assert!(recs.iter().any(|r| r.id == "hard-rock" || r.id == "punk-rock"), "should suggest children of rock");
        // Punks: with no history, still returns suggestions based on roots.
        let cold = m.recommendations(&[], &[], &lib);
        assert!(!cold.is_empty());
    }

    #[test]
    fn identifies_genres_from_free_text() {
        let m = GenreMap::load();
        assert_eq!(m.identify_text("Daft Punk - Get Lucky (Official Audio)")[0], "house");
        // "Daft Punk" must not be read as the punk genre.
        assert!(!m.identify_text("Daft Punk - Get Lucky (Official Audio)").contains(&"punk-rock".to_string()));
        assert_eq!(m.identify_text("DaftPunkVEVO")[0], "house");
        let bunny = m.identify_text("Bad Bunny - Tití me preguntó");
        assert!(bunny.contains(&"reggaeton".to_string()) && bunny.contains(&"latin-trap".to_string()));
        assert_eq!(m.identify_text("Synth-Pop mix 2024")[0], "synth-pop");
        assert_eq!(m.identify_text("Depeche Mode - Enjoy the Silence")[0], "synth-pop");
        // Whole-word matching: "rockstar" must not count as rock.
        assert!(!m.identify_text("Post Malone - rockstar").contains(&"rock".to_string()));
        assert!(m.identify_text("").is_empty());
    }

    #[test]
    fn identify_song_uses_channel_and_ignores_generic_words() {
        let m = GenreMap::load();
        assert_eq!(m.identify_song("End of Line (From TRON: Legacy/Score)", "Daft Punk")[0], "house");
        assert_eq!(m.identify_song("Get Lucky", "DaftPunkVEVO")[0], "house");
        // "Ride" is a shoegaze artist, but "on-ride" in a coaster title is not.
        assert!(m.identify_song("TRON Lightcycle / Run front seat on-ride 5K POV", "CoasterForce").is_empty());
        // Long multi-word artists can appear mid-title, e.g. soundtrack uploads.
        assert_eq!(m.identify_song("TRON: Legacy Soundtrack | DAFT PUNK | Continuous Mix", "Revived Records")[0], "house");
    }

    #[test]
    fn similar_genres_include_siblings_and_children() {
        let m = GenreMap::load();
        let s = m.similar_genres("house");
        assert!(s.iter().any(|n| n.kind == "child"));
        let synth = m.similar_genres("synth-pop");
        // Synth-Pop's parents (new-wave, krautrock, disco) share siblings such as house.
        assert!(synth.iter().any(|n| n.kind == "sibling" && n.id == "house"), "{:?}", synth);
        assert!(!synth.iter().any(|n| n.id == "synth-pop"));
    }

    #[test]
    fn hidden_gems_skip_played_tracks() {
        let m = GenreMap::load();
        let played = track("A", "Unknown", "rock");
        let fresh = track("B", "Unknown", "rock");
        let lib = vec![played.clone(), fresh.clone()];
        let gems = m.hidden_gems("rock", &[played], &lib);
        assert_eq!(gems.len(), 1);
        assert_eq!(gems[0].title, "B");
    }

    #[test]
    fn genre_radio_includes_direct_and_neighbor_tracks() {
        let m = GenreMap::load();
        let lib = vec![
            track("direct", "Unknown", "rock"),
            track("child", "Unknown", "punk rock"),
            track("unrelated", "Unknown", "reggaeton"),
        ];
        let radio = m.tracks_for_genre("rock", &lib);
        assert_eq!(radio.len(), 2);
        assert_eq!(radio[0].title, "direct");
    }
}
