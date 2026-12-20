defmodule Viewspace.Application do
  @moduledoc """
  Viewspace's server side: what the page needs a running program for. So far that is one window, the conversation with
  an assistant (`Viewspace.Assistant`, `Viewspace.Web.ChatLive`).
  """
  use Application

  @impl true
  def start(_type, _args) do
    children = [
      {Phoenix.PubSub, name: Viewspace.PubSub},
      {Task.Supervisor, name: Viewspace.Tasks},
      Viewspace.Assistant,
      Viewspace.Web.Endpoint
    ]

    Supervisor.start_link(children, strategy: :one_for_one, name: Viewspace.Supervisor)
  end
end
