import { BrowserRouter, Route, Routes } from "react-router-dom";
import { AdminDashboardPage } from "./pages/AdminDashboardPage";
import { AdminGameDetailPage } from "./pages/AdminGameDetailPage";
import { AdminLoginPage } from "./pages/AdminLoginPage";
import { AdminQuizzesPage } from "./pages/AdminQuizzesPage";
import { AuthPage } from "./pages/AuthPage";
import { HostGamePage } from "./pages/HostGamePage";
import { JoinPage } from "./pages/JoinPage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { PlayerGamePage } from "./pages/PlayerGamePage";
import { QuizBuilderPage } from "./pages/QuizBuilderPage";

export function App() {
  return (
    <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes>
        <Route path="/" element={<JoinPage />} />
        <Route path="/auth" element={<AuthPage />} />
        <Route path="/login" element={<AuthPage defaultMode="login" />} />
        <Route path="/register" element={<AuthPage defaultMode="register" />} />
        <Route path="/host/new" element={<QuizBuilderPage />} />
        <Route path="/host/:gameId" element={<HostGamePage />} />
        <Route path="/play/:gameId" element={<PlayerGamePage />} />
        <Route path="/admin/login" element={<AdminLoginPage />} />
        <Route path="/admin" element={<AdminDashboardPage />} />
        <Route path="/admin/games/:gameId" element={<AdminGameDetailPage />} />
        <Route path="/admin/quizzes" element={<AdminQuizzesPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </BrowserRouter>
  );
}
