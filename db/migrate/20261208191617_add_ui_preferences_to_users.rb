# frozen_string_literal: true

class AddUiPreferencesToUsers < ActiveRecord::Migration[8.1]
  def change
    add_column :users, :ui_preferences_jsonb, :jsonb, default: {}, null: false
  end
end
