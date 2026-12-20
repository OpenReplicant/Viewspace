import Config

config :viewspace, Viewspace.Web.Endpoint,
  adapter: Bandit.PhoenixAdapter,
  pubsub_server: Viewspace.PubSub,
  render_errors: [formats: [html: Viewspace.Web.ErrorHTML], layout: false],
  # a page may open the socket only to the address it came from, through a proxy too (it passes the Host on)
  check_origin: :conn,
  server: true

config :phoenix, :json_library, JSON
config :phoenix, :filter_parameters, ["text", "note", "password"]
config :logger, level: :info

if config_env() == :test do
  config :logger, level: :warning
  config :viewspace, password: "the-test-password", assistant: [url: "http://127.0.0.1:4911", token: "t"]

  config :viewspace, Viewspace.Web.Endpoint,
    http: [ip: {127, 0, 0, 1}, port: 4910],
    secret_key_base: String.duplicate("s", 64),
    live_view: [signing_salt: "a-test-salt"]
end
