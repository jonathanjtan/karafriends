import React, { useEffect } from "react";
import { HashRouter, Route, Routes, useParams } from "react-router";

import ControlBar from "./components/ControlBar";
import IdentityGate from "./components/IdentityGate";
import NavBar from "./components/NavBar";
import ScrollRestoringMain from "./components/ScrollRestoringMain";
import { ToastProvider } from "./components/Toast/ToastContext";
import AdhocLyricsPage from "./pages/AdhocLyricsPage";
import ArtistPage from "./pages/ArtistPage";
import ArtistSearchPage from "./pages/ArtistSearchPage";
import DamRankingPage from "./pages/DamRankingPage";
import HistoryPage from "./pages/HistoryPage";
import HomePage from "./pages/HomePage";
import JoinPage from "./pages/JoinPage";
import JoysoundArtistPage from "./pages/JoysoundArtistPage";
import JoysoundRankingPage from "./pages/JoysoundRankingPage";
import JoysoundSongPage from "./pages/JoysoundSongPage";
import KaraokeChannelSearchPage from "./pages/KaraokeChannelSearchPage";
import NiconicoPage from "./pages/NiconicoPage";
import OriconRankingPage from "./pages/OriconRankingPage";
import OriconSongPage from "./pages/OriconSongPage";
import ProfilePage from "./pages/ProfilePage";
import SongPage from "./pages/SongPage";
import SongSearchPage from "./pages/SongSearchPage";
import TuningPage from "./pages/TuningPage";
import YouTubePage from "./pages/YouTubePage";

import * as styles from "./App.module.scss";
import useQueueNotifications from "./hooks/useQueueNotifications";

// React Router keeps the same page mounted when only a route param changes, as
// it does when a song page's now-playing bar links to another song. These pages
// hold state about the thing they were opened for (the picked video, the open
// lyrics), and it must not carry over to the next one.
const KeyedByParams = ({ children }: { children: React.ReactNode }) => (
  <React.Fragment key={Object.values(useParams()).join("/")}>
    {children}
  </React.Fragment>
);

// A component only so that the hook is inside the ToastProvider.
const QueueNotifications = () => {
  useQueueNotifications();
  return null;
};

// A first-time device needs no redirect to the profile page: the identity gate
// asks who's holding the phone before anything else mounts, and its "new
// account" flow collects the name and avatar.
const App = () => {
  // NavBar owns the dark-mode toggle, but it doesn't mount behind the
  // identity gate. Without this, an unclaimed device on a dark-mode phone
  // gets a white gate. Applying the persisted choice here covers both.
  useEffect(() => {
    document.documentElement.classList.toggle(
      "dark",
      localStorage.getItem("darkMode") === "true",
    );
  }, []);

  return (
    <HashRouter>
      <div className={styles.app}>
        <IdentityGate>
          <ToastProvider>
            <QueueNotifications />
            <header>
              <NavBar />
            </header>
            <ScrollRestoringMain>
              <Routes>
                <Route
                  path="/song/:id"
                  element={
                    <KeyedByParams>
                      <SongPage />
                    </KeyedByParams>
                  }
                />
                <Route path="/artist/:id" element={<ArtistPage />} />
                <Route path="/adhocLyrics/:id" element={<AdhocLyricsPage />} />
                <Route
                  path="/joysoundSong/:id"
                  element={
                    <KeyedByParams>
                      <JoysoundSongPage />
                    </KeyedByParams>
                  }
                />
                <Route
                  path="/joysoundSong/:id/:youtubeVideoId"
                  element={
                    <KeyedByParams>
                      <JoysoundSongPage />
                    </KeyedByParams>
                  }
                />
                <Route
                  path="/joysoundArtist/:id"
                  element={<JoysoundArtistPage />}
                />
                <Route
                  path="/search/song/:query?"
                  element={<SongSearchPage />}
                />
                <Route
                  path="/search/artist/:query?"
                  element={<ArtistSearchPage />}
                />
                <Route
                  path="/search/karaoke/:query?"
                  element={<KaraokeChannelSearchPage />}
                />
                <Route
                  path="/search/youtube/:videoId?"
                  element={
                    <KeyedByParams>
                      <YouTubePage />
                    </KeyedByParams>
                  }
                />
                <Route
                  path="/search/niconico/:videoId?"
                  element={
                    <KeyedByParams>
                      <NiconicoPage />
                    </KeyedByParams>
                  }
                />
                {/* The service-specific search routes now open the merged
                    search with that catalog preselected, so old links, the
                    back button and anything still pointing at them keep
                    working. */}
                <Route
                  path="/search/joysoundSong/:query?"
                  element={
                    <SongSearchPage
                      initialSource="JOYSOUND"
                      routeBase="/search/joysoundSong"
                    />
                  }
                />
                <Route
                  path="/search/joysoundArtist/:query?"
                  element={
                    <ArtistSearchPage
                      initialSource="JOYSOUND"
                      routeBase="/search/joysoundArtist"
                    />
                  }
                />
                <Route
                  path="/ranking/joysound/:category?/:period?/:month?"
                  element={<JoysoundRankingPage />}
                />
                <Route
                  path="/ranking/dam/:category?/:period?"
                  element={<DamRankingPage />}
                />
                <Route
                  path="/ranking/oricon/:year?"
                  element={<OriconRankingPage />}
                />
                <Route
                  path="/search/oricon/:query/:artist?"
                  element={<OriconSongPage />}
                />
                <Route path="/join" element={<JoinPage />} />
                <Route path="/history" element={<HistoryPage />} />
                <Route path="/profile" element={<ProfilePage />} />
                <Route path="/tuning" element={<TuningPage />} />
                <Route path="/" element={<HomePage />} />
              </Routes>
            </ScrollRestoringMain>
            <footer>
              <ControlBar />
            </footer>
          </ToastProvider>
        </IdentityGate>
      </div>
    </HashRouter>
  );
};

export default App;
