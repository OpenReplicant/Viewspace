defmodule Viewspace.Web.ChatLive do
  @moduledoc "The window on the conversation with the assistant (`Viewspace.Assistant`)."
  use Phoenix.LiveView
  import Viewspace.Web.Said
  alias Phoenix.LiveView.JS
  alias Viewspace.Assistant

  @impl true
  def mount(_params, %{"signed_in" => true}, socket) do
    if connected?(socket), do: Assistant.subscribe()
    {:ok, socket |> assign(page_title: "Assistant", draft: 0) |> assign(Assistant.view())}
  end

  def mount(_params, _session, socket), do: {:ok, redirect(socket, to: "/")}

  @impl true
  def handle_info({:assistant, view}, socket), do: {:noreply, assign(socket, view)}

  @impl true
  def handle_event("say", %{"text" => text}, socket) do
    if String.trim(text) != "", do: Assistant.say(String.trim(text))
    # a new number is a new, empty box
    {:noreply, update(socket, :draft, &(&1 + 1))}
  end

  def handle_event("interrupt", _, socket), do: done(Assistant.interrupt(), socket)
  def handle_event("new", _, socket), do: done(Assistant.new(), socket)

  def handle_event("answer", %{"asked" => id, "yes" => yes}, socket),
    do: done(Assistant.answer(String.to_integer(id), yes == "true"), socket)

  def handle_event("good", %{"turn" => id, "good" => good}, socket),
    do: done(Assistant.good(String.to_integer(id), good == "true"), socket)

  def handle_event("class", %{"turn" => id, "class" => class}, socket) do
    if class in socket.assigns.classes, do: Assistant.class(String.to_integer(id), class)
    {:noreply, socket}
  end

  defp done(:ok, socket), do: {:noreply, socket}

  @impl true
  def render(assigns) do
    ~H"""
    <header>
      <h1>Assistant</h1>
      <span class={["up", @up && "on"]} role="status">{if @up, do: "connected", else: "not answering"}</span>
      <button :if={@turns != []} type="button" phx-click="new">New conversation</button>
    </header>

    <main id="turns" phx-hook="Follow">
      <p :if={@turns == []} class="hint">Ask something. What it does shows here as it works.</p>
      <article :for={t <- @turns} id={"turn-#{t.id}"}>
        <div class="you">{t.text}</div>
        <.steps :if={t.state == :working} steps={t.steps} results={false} />
        <details
          :if={t.steps != [] and t.state != :working}
          id={"steps-#{t.id}"}
          class="steps"
          phx-mounted={JS.ignore_attributes(["open"])}
        >
          <summary>{length(t.steps)} {if length(t.steps) == 1, do: "step", else: "steps"}</summary>
          <.steps steps={t.steps} results />
        </details>
        <div :if={t.state in [:working, :interrupted] and t.said} class="reply"><.said text={t.said} /></div>
        <p :if={t.state == :working} class="doing">{if @asking == [], do: t.doing, else: "waiting for your word"}…</p>
        <p :if={t.state == :waiting} class="doing">next…</p>
        <p :if={t.state == :interrupted} class="note">Interrupted.</p>
        <p :if={t.state == :failed} class="note bad" role="alert">No answer: {t.why}</p>
        <div :if={t.reply} class="reply"><.said text={t.reply} /></div>
        <footer :if={t.state == :answered}>
          <span>{seconds(t.took["ms"])} · {t.took["model"]}</span>
          <button
            type="button"
            aria-pressed={to_string(t.good == true)}
            phx-click="good"
            phx-value-turn={t.id}
            phx-value-good="true"
          >
            Good
          </button>
          <button
            type="button"
            aria-pressed={to_string(t.good == false)}
            phx-click="good"
            phx-value-turn={t.id}
            phx-value-good="false"
          >
            Bad
          </button>
          <form :if={@classes != []} id={"class-#{t.id}"} phx-change="class">
            <input type="hidden" name="turn" value={t.id} />
            <label>
              Sorted as
              <select name="class">
                <option :for={c <- @classes} value={c} selected={c == (t.class || t.took["class"])}>{c}</option>
              </select>
            </label>
          </form>
        </footer>
      </article>
    </main>

    <section :for={a <- @asking} class="asking" role="alertdialog" aria-label="The assistant asks">
      <p>It wants to use <strong>{a["tool"]}</strong>:</p>
      <pre>{a["arguments"]}</pre>
      <button type="button" class="yes" phx-click="answer" phx-value-asked={a["id"]} phx-value-yes="true">Allow</button>
      <button type="button" phx-click="answer" phx-value-asked={a["id"]} phx-value-yes="false">Refuse</button>
    </section>

    <form id="say" phx-submit="say">
      <textarea id={"text-#{@draft}"} name="text" rows="2" aria-label="Message" phx-hook="Write" placeholder={hint(@turns)}></textarea>
      <button type="submit">Send</button>
      <button :if={working?(@turns)} id="stop" type="button" phx-click="interrupt">Stop</button>
    </form>
    """
  end

  attr :steps, :list, required: true
  attr :results, :boolean, required: true

  defp steps(assigns) do
    ~H"""
    <ol class="steps">
      <li :for={s <- @steps} class={s.state}>
        <span class="what">{s.what}</span>
        <code :if={s.with}>{s.with}</code>
        <pre :if={s.out && (@results or s.state == :failed)}>{s.out}</pre>
      </li>
    </ol>
    """
  end

  defp working?(turns), do: Enum.any?(turns, &(&1.state in [:working, :waiting]))
  defp hint(turns), do: if(working?(turns), do: "Sending cuts in on what it is doing", else: "Message")
  defp seconds(ms) when is_integer(ms), do: "#{Float.round(ms / 1000, 1)} s"
  defp seconds(_), do: ""

  @doc "The page around the window."
  def page(assigns) do
    ~H"""
    <!DOCTYPE html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="csrf-token" content={Plug.CSRFProtection.get_csrf_token()} />
        <title>{assigns[:page_title]}</title>
        <link rel="stylesheet" href="/app.css" />
        <script defer src="/vendor/phoenix.min.js">
        </script>
        <script defer src="/vendor/phoenix_live_view.min.js">
        </script>
        <script defer src="/app.js">
        </script>
      </head>
      <body>{@inner_content}</body>
    </html>
    """
  end
end
