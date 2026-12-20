defmodule Viewspace.Assistant do
  @moduledoc """
  The conversation with the assistant: one, whoever looks at it and in however many windows. It is kept in memory, so it
  lasts until `new/0` or a restart; the assistant's own ledgers keep everything.

  One message is with the assistant at a time. What is said while it works cuts in: the message being worked on is
  interrupted, and the new one goes next, with what was said before it.

  `view/0` is all a window shows, and `subscribe/0` sends it as `{:assistant, view}` whenever it changes:

  - `turns`, oldest first, each `%{id, text, state, reply, said, why, took, steps, doing, good, class}`; `state` is `:waiting`,
    `:working`, `:answered`, `:interrupted` or `:failed`, `doing` says what it is at, and `said` is what it has written so
    far, until there is a reply;
  - `asking`, the calls that wait for a person's yes; `classes`, what a message can be sorted as; `up`, whether the
    assistant answers.
  """
  use GenServer
  alias Viewspace.Assistant.Client

  @topic "assistant"
  @retry 2_000

  def start_link(opts \\ []), do: GenServer.start_link(__MODULE__, opts, name: __MODULE__)

  def subscribe, do: Phoenix.PubSub.subscribe(Viewspace.PubSub, @topic)
  def view, do: GenServer.call(__MODULE__, :view)

  @doc "Says something to the assistant."
  def say(text), do: GenServer.call(__MODULE__, {:say, text})

  @doc "Interrupts the message being worked on."
  def interrupt, do: GenServer.call(__MODULE__, :interrupt)

  @doc "Forgets the conversation and starts another."
  def new, do: GenServer.call(__MODULE__, :new)

  @doc "Lets a call that waits go ahead, or not."
  def answer(asked, yes), do: GenServer.call(__MODULE__, {:answer, asked, yes})

  @doc "Says whether turn `id` was answered well."
  def good(id, good), do: GenServer.call(__MODULE__, {:good, id, good})

  @doc "Says what turn `id` should have been sorted as, which the assistant learns."
  def class(id, class), do: GenServer.call(__MODULE__, {:class, id, class})

  ## The process

  @impl true
  def init(_) do
    {:ok, follow(%{turns: [], last: 0, seen: nil, tasks: %{}, asking: [], classes: [], up: false})}
  end

  @impl true
  def handle_call(:view, _from, s), do: {:reply, show(s), s}

  def handle_call({:say, text}, _from, s) do
    id = s.last + 1
    turn = %{id: id, text: text, state: :waiting, reply: nil, why: nil, took: %{}, steps: [], doing: nil, good: nil}
    turn = Map.merge(turn, %{class: nil, run: nil, said: nil})
    if working(s), do: post(nil, "/interrupt", %{})
    {:reply, :ok, changed(next(%{s | last: id, turns: s.turns ++ [turn]}))}
  end

  def handle_call(:interrupt, _from, s) do
    if working(s), do: post(nil, "/interrupt", %{})
    {:reply, :ok, s}
  end

  def handle_call(:new, _from, s) do
    if working(s), do: post(nil, "/interrupt", %{})
    {:reply, :ok, changed(%{s | turns: []})}
  end

  def handle_call({:answer, asked, yes}, _from, s) do
    post(nil, "/answers", %{"asked" => asked, "yes" => yes})
    {:reply, :ok, changed(%{s | asking: Enum.reject(s.asking, &(&1["id"] == asked))})}
  end

  def handle_call({:good, id, good}, _from, s) do
    {:reply, :ok, judge(s, id, "message", "/results", %{"good" => good}, %{good: good})}
  end

  def handle_call({:class, id, class}, _from, s) do
    {:reply, :ok, judge(s, id, "triage", "/corrections", %{"class" => class}, %{class: class})}
  end

  @impl true
  def handle_info({ref, result}, s) when is_map_key(s.tasks, ref) do
    Process.demonitor(ref, [:flush])
    finished(ref, result, s)
  end

  def handle_info({:DOWN, ref, _, _, _}, s) when is_map_key(s.tasks, ref),
    do: finished(ref, {:error, "the request failed"}, s)

  def handle_info(:follow, s), do: {:noreply, follow(s)}
  # an answer nobody waits for, such as an interrupt's
  def handle_info(_, s), do: {:noreply, s}

  defp finished(ref, result, s) do
    {task, s} = pop_in(s.tasks[ref])

    case {task, result} do
      {:follow, {:ok, now}} ->
        s = Enum.reduce(now["events"], s, &event/2)

        {:noreply,
         s
         |> Map.merge(%{seen: now["last"], asking: now["asking"], classes: now["classes"], up: true})
         |> changed()
         |> follow()}

      {:follow, _} ->
        Process.send_after(self(), :follow, @retry)
        {:noreply, changed(%{s | up: false, asking: []})}

      {{:turn, id}, result} ->
        {:noreply, s |> turn(id, &ended(&1, result)) |> next() |> changed()}

      {{:judge, id, marks}, {:ok, _}} ->
        {:noreply, s |> turn(id, &Map.merge(&1, marks)) |> changed()}

      {{:judge, _, _}, _} ->
        {:noreply, s}
    end
  end

  defp ended(turn, {:ok, %{"reply" => reply} = took}),
    do: %{turn | state: :answered, reply: reply, took: took, doing: nil}

  defp ended(turn, {:ok, %{"reason" => "interrupted"} = took}),
    do: %{turn | state: :interrupted, took: took, doing: nil}

  defp ended(turn, {:ok, took}), do: %{turn | state: :failed, why: took["reason"], took: took, doing: nil}
  defp ended(turn, {:error, why}), do: %{turn | state: :failed, why: why, doing: nil}

  # the last thing said is what is wanted; what was said before it and never sent goes along as said
  defp next(s) do
    waiting = for %{state: :waiting} = t <- s.turns, do: t.id

    if working?(s) or waiting == [] do
      s
    else
      id = List.last(waiting)

      s = %{
        s
        | turns: for(t <- s.turns, do: if(t.state == :waiting and t.id != id, do: %{t | state: :interrupted}, else: t))
      }

      {before, [now | _]} = Enum.split_while(s.turns, &(&1.id != id))

      # all of them: Morphogen cuts, so that a message begins as the one before it did
      earlier =
        for t <- before,
            do:
              t.took
              |> Map.take(if(t.reply, do: ["message"], else: []))
              |> Map.merge(%{"text" => t.text, "reply" => t.reply || "(no answer: #{t.why || "interrupted"})"})

      ref = post(self(), "/messages", %{"text" => now.text, "earlier" => earlier})
      s |> put_in([:tasks, ref], {:turn, id}) |> turn(id, &%{&1 | state: :working, doing: "reading your message"})
    end
  end

  defp working(s), do: Enum.find(s.turns, &(&1.state == :working))
  # a message of a conversation that was forgotten may still be with the assistant
  defp working?(s), do: Enum.any?(s.tasks, &match?({_, {:turn, _}}, &1))

  defp judge(s, id, key, path, body, marks) do
    case Enum.find(s.turns, &(&1.id == id)) do
      %{took: %{^key => seq}} when is_integer(seq) ->
        put_in(s.tasks[post(self(), path, Map.put(body, key, seq))], {:judge, id, marks})

      _ ->
        s
    end
  end

  defp turn(s, id, change), do: %{s | turns: for(t <- s.turns, do: if(t.id == id, do: change.(t), else: t))}

  defp follow(s) do
    body = if s.seen && s.up, do: %{"after" => s.seen}, else: %{}
    put_in(s.tasks[post(self(), "/events", body)], :follow)
  end

  # with no one to tell, the answer is dropped (handle_info's last clause)
  defp post(_to, path, body), do: Task.Supervisor.async_nolink(Viewspace.Tasks, Client, :post, [path, body]).ref

  defp changed(s) do
    Phoenix.PubSub.broadcast(Viewspace.PubSub, @topic, {:assistant, show(s)})
    s
  end

  defp show(s), do: Map.take(s, [:turns, :asking, :classes, :up])

  ## What the assistant does, as steps of the message it is working on

  defp event(event, s) do
    case working(s) do
      nil -> s
      t -> turn(s, t.id, &step(&1, event["event"], event))
    end
  end

  # only the assistant's own run writes to the person; a sub-agent's is told of by its steps
  defp step(t, "SessionStart", e), do: %{t | run: e["run"]}
  defp step(%{run: run} = t, "ModelText", %{"run" => run, "text" => text}), do: %{t | said: text}
  defp step(t, "PreModelCall", _), do: %{t | doing: "working"}

  defp step(t, "PostModelCall", %{"error" => why}) when is_binary(why),
    do: add(t, %{what: "model", state: :failed, out: why})

  defp step(t, "PostTier", %{"action" => class, "cell" => "triage"}) when is_binary(class),
    do: add(t, %{what: "sorted as " <> class, state: :done})

  defp step(t, "PreToolUse", e),
    do: %{
      add(t, %{what: e["tool"], with: e["arguments"], state: :working})
      | doing: if(e["tool"] == "remind", do: "looking in memory", else: "using #{e["tool"]}")
    }

  defp step(t, "PostToolUse", e), do: close(t, e, :done)
  defp step(t, "PostToolUseFailure", e), do: close(t, e, :failed)

  defp step(t, "SubagentStart", e),
    do: %{add(t, %{what: "#{e["agent"]} starts", state: :done}) | doing: "#{e["agent"]} at work"}

  # a refused call never runs, so nothing else ends it
  defp step(t, "PersonAnswered", %{"yes" => false} = e), do: close(t, Map.put(e, "result", e["reason"]), :failed)
  defp step(t, _, _), do: t

  defp add(t, step), do: %{t | steps: t.steps ++ [Map.merge(%{with: nil, out: nil}, step)]}

  # a sub-agent's calls come between the start and the end of the call that started it
  defp close(t, e, state) do
    open = t.steps |> Enum.reverse() |> Enum.find_index(&(&1.state == :working and &1.what == e["tool"]))
    if open, do: %{t | steps: List.update_at(t.steps, -1 - open, &%{&1 | state: state, out: e["result"]})}, else: t
  end
end
