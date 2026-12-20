defmodule Viewspace.MixProject do
  use Mix.Project

  # Elixir 1.18.4 on OTP 27.3.4, the pair Morphogen's system layer is developed on.
  def project do
    [
      app: :viewspace,
      version: "0.1.0",
      elixir: "~> 1.18",
      start_permanent: Mix.env() == :prod,
      deps: [
        {:phoenix, "1.8.19"},
        {:phoenix_live_view, "1.2.18"},
        {:phoenix_html, "4.4.0"},
        {:bandit, "1.16.0"},
        {:lazy_html, "0.1.17", only: :test}
      ]
    ]
  end

  def application, do: [extra_applications: [:logger, :inets], mod: {Viewspace.Application, []}]
end
