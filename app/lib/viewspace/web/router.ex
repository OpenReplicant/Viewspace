defmodule Viewspace.Web.Router do
  @moduledoc """
  Every page asks for the password, by HTTP's Basic scheme, so a proxy that has signed a person in can give it for them
  (README, "Signing in"); the name does not matter. The page's socket is let in by the session that page was given.
  """
  use Phoenix.Router
  import Phoenix.LiveView.Router

  @csp Enum.join(
         [
           "default-src 'none'",
           "script-src 'self'",
           "style-src 'self'",
           "img-src 'self' data:",
           "connect-src 'self'",
           "form-action 'self'",
           "base-uri 'none'",
           "frame-ancestors 'self'"
         ],
         "; "
       )

  pipeline :page do
    plug :accepts, ["html"]
    plug :signed_in
    plug :fetch_session
    plug :protect_from_forgery
    plug :put_secure_browser_headers, %{"content-security-policy" => @csp, "cache-control" => "no-store"}
    plug :put_root_layout, html: {Viewspace.Web.ChatLive, :page}
    plug :let_in
  end

  scope "/" do
    pipe_through :page
    live "/", Viewspace.Web.ChatLive
  end

  get "/health", Viewspace.Web.Health, []

  defp signed_in(conn, _) do
    with {_, given} <- Plug.BasicAuth.parse_basic_auth(conn),
         true <- Plug.Crypto.secure_compare(given, Application.fetch_env!(:viewspace, :password)) do
      conn
    else
      _ -> conn |> Plug.BasicAuth.request_basic_auth(realm: "Viewspace") |> halt()
    end
  end

  defp let_in(conn, _), do: put_session(conn, "signed_in", true)
end

defmodule Viewspace.Web.Health do
  @moduledoc false
  def init(opts), do: opts
  def call(conn, _), do: Plug.Conn.send_resp(conn, 200, "ok")
end

defmodule Viewspace.Web.ErrorHTML do
  @moduledoc false
  def render(template, _assigns), do: Phoenix.Controller.status_message_from_template(template)
end
