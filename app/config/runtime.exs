import Config

if config_env() != :test do
  env = fn name -> System.get_env(name) || raise "#{name} is not set" end
  {:ok, bind} = "VIEWSPACE_APP_BIND" |> System.get_env("127.0.0.1") |> to_charlist() |> :inet.parse_address()
  password = env.("VIEWSPACE_APP_PASSWORD")
  byte_size(password) >= 12 || raise "VIEWSPACE_APP_PASSWORD is shorter than 12 characters"

  config :viewspace,
    password: password,
    assistant: [url: env.("VIEWSPACE_ASSISTANT_URL"), token: env.("VIEWSPACE_ASSISTANT_TOKEN")]

  config :viewspace, Viewspace.Web.Endpoint,
    http: [ip: bind, port: "VIEWSPACE_APP_PORT" |> System.get_env("8110") |> String.to_integer()],
    # new at each start: a browser that was signed in signs in again by itself
    secret_key_base: Base.encode64(:crypto.strong_rand_bytes(48)),
    live_view: [signing_salt: Base.encode64(:crypto.strong_rand_bytes(12))]
end
