defmodule Viewspace.Web.Endpoint do
  use Phoenix.Endpoint, otp_app: :viewspace

  @session [store: :cookie, key: "_viewspace_app", signing_salt: "session", same_site: "Strict"]

  socket "/live", Phoenix.LiveView.Socket, websocket: [connect_info: [session: @session]], longpoll: false

  # the two libraries as their packages ship them: no build step
  plug Plug.Static, at: "/vendor", from: {:phoenix, "priv/static"}, only: ["phoenix.min.js"]
  plug Plug.Static, at: "/vendor", from: {:phoenix_live_view, "priv/static"}, only: ["phoenix_live_view.min.js"]
  plug Plug.Static, at: "/", from: :viewspace, only: ["app.js", "app.css"]
  plug Plug.Parsers, parsers: [:urlencoded]
  plug Plug.Session, @session
  plug Viewspace.Web.Router
end
