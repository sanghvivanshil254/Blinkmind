import { io, Socket } from "socket.io-client";

export function createGameSocket(token: string): Socket {
  return io("/", {
    auth: { token },
    autoConnect: true,
    reconnection: true,
    reconnectionDelay: 500,
    reconnectionDelayMax: 4000,
  });
}

export function getHostToken(gameId: string): string | null {
  return localStorage.getItem(`blinkmind:hostToken:${gameId}`);
}

export function setHostToken(gameId: string, token: string): void {
  localStorage.setItem(`blinkmind:hostToken:${gameId}`, token);
}

export function getPlayerToken(gameId: string): string | null {
  return localStorage.getItem(`blinkmind:playerToken:${gameId}`);
}

export function setPlayerToken(gameId: string, token: string): void {
  localStorage.setItem(`blinkmind:playerToken:${gameId}`, token);
}
