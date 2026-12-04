// Routes, kept in the URL hash so a reload reopens the same screen:
//   #/                          home
//   #/project/<place>/<folder>  editor
//   #/store                     the pack store (S3.8)
//   #/store/<pack id>           a pack's page in the store: the web store's "Open in Renderly"
//                               link (the app URL plus this hash)

import { useEffect, useState } from "react";
import type { Place } from "./places";

export type Route =
  | { name: "home" }
  | { name: "editor"; place: Place; folder: string }
  | { name: "store"; pack: string | null };

export function parseRoute(hash: string): Route {
  const match = /^#\/project\/(browser|disk)\/([^/]+)$/.exec(hash);
  if (match?.[1] && match[2])
    return { name: "editor", place: match[1] as Place, folder: decodeURIComponent(match[2]) };
  const store = /^#\/store(?:\/([^/]+))?\/?$/.exec(hash);
  if (store) return { name: "store", pack: store[1] ? decodeURIComponent(store[1]) : null };
  return { name: "home" };
}

export function href(route: Route): string {
  if (route.name === "home") return "#/";
  if (route.name === "store")
    return route.pack ? `#/store/${encodeURIComponent(route.pack)}` : "#/store";
  return `#/project/${route.place}/${encodeURIComponent(route.folder)}`;
}

export function navigate(route: Route): void {
  location.hash = href(route);
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(location.hash));
  useEffect(() => {
    const update = () => setRoute(parseRoute(location.hash));
    addEventListener("hashchange", update);
    return () => removeEventListener("hashchange", update);
  }, []);
  return route;
}
