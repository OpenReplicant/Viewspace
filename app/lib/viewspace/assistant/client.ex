defmodule Viewspace.Assistant.Client do
  @moduledoc """
  The assistant's HTTP contract, which Morphogen's `Morphogen.Messages.Endpoint` serves: JSON posted to `/messages`,
  `/interrupt`, `/events`, `/answers`, `/corrections` and `/results`, with a bearer token.
  """

  @doc "Posts `body` to `path`: `{:ok, reply}`, or `{:error, why}` in words. Waits as long as the assistant takes."
  def post(path, body) do
    opts = Application.fetch_env!(:viewspace, :assistant)
    # a connection each: one kept for the next request may be closing just as it is sent
    headers = [{~c"authorization", to_charlist("Bearer " <> opts[:token])}, {~c"connection", ~c"close"}]
    request = {to_charlist(opts[:url] <> path), headers, ~c"application/json", JSON.encode!(body)}
    http = [timeout: :infinity, connect_timeout: 3_000]

    case :httpc.request(:post, request, http, [body_format: :binary], profile()) do
      {:ok, {{_, 200, _}, _, body}} -> JSON.decode(body)
      {:ok, {{_, status, _}, _, body}} -> {:error, why(status, body)}
      {:error, _} -> {:error, "the assistant does not answer"}
    end
  end

  defp why(status, body) do
    case JSON.decode(body) do
      {:ok, %{"message" => why}} -> why
      _ -> "the assistant answered with HTTP #{status}"
    end
  end

  # a profile of its own, which never puts a request behind one that may take minutes on the same connection
  defp profile do
    with {:ok, _} <- :inets.start(:httpc, profile: :viewspace),
         do: :httpc.set_options([max_keep_alive_length: 0], :viewspace)

    :viewspace
  end
end
