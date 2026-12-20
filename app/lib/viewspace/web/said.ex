defmodule Viewspace.Web.Said do
  @moduledoc """
  A reply as it is shown: paragraphs, blocks of code, and code and bold in a line. Of Markdown, that is what makes the
  assistant's short answers hard to read when left raw; the rest stays as it was written.
  """
  use Phoenix.Component

  attr :text, :string, required: true

  def said(assigns) do
    ~H"""
    <%= for {kind, part} <- blocks(@text) do %>
      <pre :if={kind == :code}><code>{part}</code></pre>
      <p :if={kind == :text}>{line(part)}</p>
    <% end %>
    """
  end

  # not a template: a space in one would show
  defp line(text) do
    for {kind, part} <- in_line(text) do
      {:safe, part} = Phoenix.HTML.html_escape(part)

      case kind do
        :text -> {:safe, part}
        :code -> {:safe, ["<code>", part, "</code>"]}
        :bold -> {:safe, ["<strong>", part, "</strong>"]}
      end
    end
  end

  @doc "The blocks of a text: `{:text, paragraph}` and `{:code, lines}`. A block of code that was never closed is one."
  def blocks(text) do
    text
    |> String.split(~r/^[ \t]*```[^\n]*\n?/m)
    |> Enum.with_index()
    |> Enum.flat_map(fn
      {code, i} when rem(i, 2) == 1 -> [{:code, String.trim_trailing(code, "\n")}]
      {text, _} -> for p <- String.split(text, ~r/\n\s*\n/), p = String.trim(p), p != "", do: {:text, p}
    end)
  end

  @doc "The parts of a line."
  def in_line(text) do
    for part <- Regex.split(~r/`[^`\n]+`|\*\*[^*\n]+\*\*/, text, include_captures: true), part != "" do
      case part do
        "`" <> _ when byte_size(part) > 2 -> {:code, String.trim(part, "`")}
        "**" <> _ when byte_size(part) > 4 -> {:bold, String.trim(part, "*")}
        _ -> {:text, part}
      end
    end
  end
end
