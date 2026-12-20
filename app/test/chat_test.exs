defmodule Viewspace.ChatTest do
  # the window against a scripted assistant on 127.0.0.1
  use ExUnit.Case, async: false
  import Phoenix.ConnTest, except: [post: 2]
  import Phoenix.LiveViewTest
  import Plug.Conn
  alias Viewspace.Assistant

  @endpoint Viewspace.Web.Endpoint
  @password "the-test-password"

  defmodule Scripted do
    # hands each request to the test, which answers when it likes
    use Plug.Router
    plug :match
    plug Plug.Parsers, parsers: [:json], json_decoder: JSON
    plug :dispatch

    post _ do
      ["Bearer t"] = get_req_header(conn, "authorization")
      if pid = Process.whereis(:test), do: send(pid, {conn.request_path, conn.body_params, self()})

      receive do
        {status, body} -> conn |> put_resp_content_type("application/json") |> send_resp(status, JSON.encode!(body))
      end
    end
  end

  setup do
    Process.register(self(), :test)
    # a conversation of its own for each test, begun once the last one's is over
    Supervisor.terminate_child(Viewspace.Supervisor, Assistant)
    for pid <- Task.Supervisor.children(Viewspace.Tasks), do: Task.Supervisor.terminate_child(Viewspace.Tasks, pid)
    quick = [shutdown_timeout: 10]

    start_supervised!(
      {Bandit, plug: Scripted, ip: {127, 0, 0, 1}, port: 4911, startup_log: false, thousand_island_options: quick}
    )

    {:ok, _} = Supervisor.restart_child(Viewspace.Supervisor, Assistant)
    assert_receive {"/events", body, feed} when body == %{}, 5_000
    tell(feed, [], last: 10)
    assert_receive {"/events", %{"after" => 10}, feed}, 5_000
    %{feed: feed}
  end

  defp tell(feed, events, more \\ []) do
    now = %{"events" => events, "last" => more[:last] || 11, "asking" => more[:asking] || [], "classes" => ["a", "b"]}
    send(feed, {200, now})
  end

  defp signed_in, do: put_req_header(build_conn(), "authorization", Plug.BasicAuth.encode_basic_auth("me", @password))

  defp open do
    {:ok, view, _} = live(signed_in(), "/")
    view
  end

  defp say(view, text), do: view |> form("#say", text: text) |> render_submit()

  # what the window shows once it shows it
  defp shows(view, text, tries \\ 200) do
    cond do
      render(view) =~ text -> :ok
      tries == 0 -> flunk("never showed #{inspect(text)} in #{render(view)}")
      true -> Process.sleep(10) && shows(view, text, tries - 1)
    end
  end

  test "no page and no socket without the password" do
    for conn <- [
          build_conn(),
          put_req_header(build_conn(), "authorization", Plug.BasicAuth.encode_basic_auth("me", "wrong"))
        ] do
      conn = get(conn, "/")
      assert conn.status == 401
      refute conn.resp_body =~ "csrf-token"
    end

    assert {:error, {:redirect, _}} = live_isolated(build_conn(), Viewspace.Web.ChatLive, session: %{})
  end

  test "the page runs no script or style but its own, and all it names is served" do
    conn = get(signed_in(), "/")
    page = html_response(conn, 200)
    [csp] = get_resp_header(conn, "content-security-policy")
    assert csp =~ "script-src 'self'" and not (csp =~ "unsafe")
    refute page =~ ~r/<script[^>]*>\s*[^\s<]/
    refute page =~ ~r/ style=| on[a-z]+=/
    for [_, path] <- Regex.scan(~r/(?:src|href)="([^"]+)"/, page), do: assert(get(build_conn(), path).status == 200)
  end

  test "a message, its steps as they happen, and the answer", %{feed: feed} do
    view = open()
    say(view, "which port?")
    assert_receive {"/messages", %{"text" => "which port?", "earlier" => []}, message}

    tell(feed, [
      %{"event" => "PostTier", "cell" => "triage", "action" => "a"},
      %{"event" => "PreToolUse", "tool" => "read", "arguments" => ~s({"path":"<x>"})}
    ])

    shows(view, "using read")
    assert_receive {"/events", %{"after" => 11}, feed}

    # what it writes shows as it is written; what a sub-agent writes does not
    tell(
      feed,
      [
        %{"event" => "SessionStart", "cell" => "assistant", "run" => 5},
        %{"event" => "ModelText", "run" => 5, "text" => "Let me **look**"},
        %{"event" => "ModelText", "run" => 6, "text" => "my report"}
      ],
      last: 11
    )

    shows(view, "Let me <strong>look</strong>")
    refute render(view) =~ "my report"
    assert_receive {"/events", %{"after" => 11}, feed}
    tell(feed, [%{"event" => "PostToolUse", "tool" => "read", "result" => "port 1"}], last: 12)
    shows(view, "li class=\"done\"><span class=\"what\">read")
    refute render(view) =~ "port 1"
    assert render(view) =~ "&lt;x&gt;"
    took = %{"message" => 7, "triage" => 3, "class" => "a", "model" => "m", "ms" => 1200}
    send(message, {200, Map.put(took, "reply", "Port **8080** in `x`:\n\n```\n<b>\n```")})
    shows(view, "<strong>8080</strong>")
    refute render(view) =~ "Let me"
    assert render(view) =~ "<pre><code>&lt;b&gt;</code></pre>"
    assert render(view) =~ "1.2 s"
    assert render(view) =~ "port 1"

    view |> element("button", "Bad") |> render_click()
    assert_receive {"/results", %{"message" => 7, "good" => false}, results}
    send(results, {200, %{}})
    view |> form("#class-1", class: "b") |> render_change()
    assert_receive {"/corrections", %{"triage" => 3, "class" => "b"}, corrections}
    send(corrections, {200, %{}})

    # another window shows the same conversation, and what comes next has what came before
    assert render(open()) =~ "which port?"
    say(view, "thanks")

    assert_receive {"/messages", %{"earlier" => [%{"text" => "which port?", "reply" => "Port" <> _, "message" => 7}]},
                    _}
  end

  test "what is said while it works cuts in, and only the last of it is sent" do
    view = open()
    say(view, "one")
    assert_receive {"/messages", %{"text" => "one"}, first}
    say(view, "two")
    assert_receive {"/interrupt", _, stop}
    send(stop, {200, %{}})
    say(view, "three")
    refute_receive {"/messages", _, _}, 100
    send(first, {200, %{"reason" => "interrupted", "triage" => 1}})
    assert_receive {"/messages", %{"text" => "three", "earlier" => earlier}, last}
    assert [%{"text" => "one"}, %{"text" => "two", "reply" => "(no answer: interrupted)"}] = earlier
    shows(view, "Interrupted.")
    view |> element("#stop") |> render_click()
    assert_receive {"/interrupt", _, _}
    send(last, {200, %{"reply" => "done"}})
    shows(view, "done")
    refute has_element?(view, "#stop")
  end

  test "a new conversation keeps nothing, and waits for the message still being stopped" do
    view = open()
    say(view, "one")
    assert_receive {"/messages", %{"text" => "one"}, first}
    view |> element("button", "New conversation") |> render_click()
    assert_receive {"/interrupt", _, _}
    say(view, "two")
    refute_receive {"/messages", _, _}, 100
    send(first, {200, %{"reply" => "too late"}})
    assert_receive {"/messages", %{"text" => "two", "earlier" => []}, _}
    refute render(view) =~ "too late"
  end

  test "a call that waits is shown, and the person's word is sent", %{feed: feed} do
    view = open()
    say(view, "remember tea")
    assert_receive {"/messages", _, _}
    asks = %{"id" => 11, "tool" => "note", "arguments" => "tea", "event" => "AskedPerson"}
    tell(feed, [asks, %{"event" => "PreToolUse", "tool" => "note", "arguments" => "tea"}], asking: [asks])
    shows(view, "It wants to use")
    assert render(view) =~ "waiting for your word"
    assert_receive {"/events", %{"after" => 11}, feed}
    view |> element("button", "Refuse") |> render_click()
    assert_receive {"/answers", %{"asked" => 11, "yes" => false}, _}
    refute render(view) =~ "It wants to use"
    tell(feed, [%{"event" => "PersonAnswered", "tool" => "note", "yes" => false, "reason" => "not that"}], last: 12)
    shows(view, "not that")
    assert has_element?(view, "li.failed", "note")
  end

  test "an assistant that is down is said so, and a failed message too", %{feed: feed} do
    view = open()
    say(view, "one")
    assert_receive {"/messages", _, message}
    send(message, {503, %{"message" => "the cell is down"}})
    shows(view, "No answer: the cell is down")
    send(feed, {503, %{}})
    shows(view, "not answering")
    assert_receive {"/events", body, _} when body == %{}, 5_000
  end
end
